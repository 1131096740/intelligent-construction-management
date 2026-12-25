import { Test } from "@nestjs/testing";
import { SpotProcurementReadService } from "./spot-procurement-read.service";
import { SpotProcurementSettlementService } from "./spot-procurement-settlement.service";
import { FileService } from "../file/file.service";
import { mockConfiguredApprovalAssignments } from "../../prisma/fixtures/project-approval-configuration";
import "reflect-metadata";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  RequestMethod
} from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { Prisma } from "@prisma/client";
import { REQUIRED_PROJECT_ACTION_KEY } from "../auth/decorators/require-project-role.decorator";
import { createApiValidationPipe } from "../validation/api-validation";
import { RecordSpotProcurementPaymentDto } from "./dto/record-spot-procurement-payment.dto";
import { AbandonSpotProcurementPaymentDraftDto } from "./dto/abandon-spot-procurement-payment-draft.dto";
import { ReviewSpotProcurementPaymentDto } from "./dto/review-spot-procurement-payment.dto";
import { UpdateSpotProcurementPaymentDraftDto } from "./dto/update-spot-procurement-payment-draft.dto";
import { SpotProcurementPaymentController } from "./spot-procurement-payment.controller";
import { SpotProcurementPaymentService } from "./spot-procurement-payment.service";
import { SPOT_PROCUREMENT_PAYMENT_APPROVAL_SOURCE_TYPE } from "./spot-procurement-operating-source.adapter";
import { paymentApprovalNodes } from "./spot-procurement-approval-nodes";

const version = {
  id: "version-1",
  procurementId: "procurement-1",
  projectId: "project-1",
  procurementCode: "LXCG-001",
  currentVersionId: "version-1",
  rootStatus: "approved_in_progress",
  versionStatus: "approved",
  versionNo: 1,
  supplierPartyId: "party-1",
  supplierKey: "party:party-1",
  supplierNameSnapshot: "北京某某商贸",
  handlerUserId: "material-1",
  totalAmountCents: 10_000n
};

const draftPayment = {
  id: "payment-1",
  projectId: "project-1",
  procurementId: "procurement-1",
  procurementVersionId: "version-1",
  code: "LXCG-001-V1-P001",
  status: "draft",
  settlementAmountCents: 10_000n,
  supplierBalanceAmountCents: 0n,
  companyPaymentAmountCents: 10_000n,
  paidAmountCents: 0n,
  executedSupplierBalanceAmountCents: 0n,
  canceledAmountCents: 0n,
  canceledCompanyPaymentAmountCents: 0n,
  canceledSupplierBalanceAmountCents: 0n,
  paymentPath: null,
  paymentMethod: null,
  payeePartyId: "party-1",
  payeeUserId: null,
  payeeNameSnapshot: "北京某某商贸",
  payeeAccountNameSnapshot: null,
  payeeBankNameSnapshot: null,
  payeeBankAccountSnapshot: null,
  expectedPaymentAt: null,
  paymentNote: null,
  supportingAttachmentFileId: null,
  merchantPaymentProofFileId: null,
  balanceOverrideReason: null,
  handlerUserId: "material-1",
  createdByUserId: "manager-1",
  submittedAt: null,
  approvedAt: null,
  invalidatedAt: null,
  invalidatedByUserId: null,
  invalidatedReason: null,
  updatedAt: new Date("2026-07-20T08:00:00.000Z")
};

function transactionDelegate() {
  return {
    $queryRaw: jest.fn(),
    userPosition: { findMany: jest.fn() },
    projectMember: { findMany: jest.fn().mockResolvedValue([]) },
    position: { findMany: jest.fn() },
    user: {
      findUnique: jest.fn().mockResolvedValue({
        id: "material-1",
        name: "张三",
        isActive: true
      })
    },
    fileObject: {
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([
        {
          id: "file-support",
          storageStatus: "active",
          uploadedByUserId: "material-1"
        }
      ])
    },
    spotProcurementPayment: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn()
    },
    spotProcurementVersion: { findUnique: jest.fn() },
    spotProcurementPaymentLine: {
      findMany: jest.fn().mockResolvedValue([]),
      createMany: jest.fn()
    },
    spotProcurementLine: {
      findMany: jest.fn().mockResolvedValue([])
    },
    spotProcurementDiscrepancy: {
      findFirst: jest.fn().mockResolvedValue(null)
    },
    spotProcurement: {
      findMany: jest.fn().mockResolvedValue([])
    },
    spotProcurementRefund: {
      findMany: jest.fn().mockResolvedValue([])
    },
    spotProcurementPaymentExecution: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn()
    },
    spotProcurementPaymentExecutionVoucher: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      createMany: jest.fn()
    },
    spotProcurementPaymentMethodOption: {
      findMany: jest.fn().mockResolvedValue([]),
      createMany: jest.fn()
    },
    spotProcurementPaymentChannel: {
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn()
    },
    spotProcurementPaymentAttachment: {
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn(),
      createMany: jest.fn()
    },
    projectReceipt: { findMany: jest.fn() },
    paymentRequest: { findMany: jest.fn() },
    projectExpenseRequest: { findMany: jest.fn() },
    approvalInstance: {
      create: jest.fn().mockResolvedValue({
        id: "approval-1",
        status: "approval_pending",
        currentNodeIndex: 0
      }),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 })
    },
    approvalActionLog: { create: jest.fn() },
    auditLog: { create: jest.fn().mockResolvedValue({ id: "audit-1" }), findMany: jest.fn().mockResolvedValue([]) }
  };
}

const CANONICAL_GLOBAL_ROLES = new Set([
  "chairman",
  "general_manager",
  "engineering_department_director",
  "finance_staff",
  "finance_director",
  "contract_director",
  "budget_director",
  "material_director",
  "comprehensive_director"
]);

function roles(
  tx: ReturnType<typeof transactionDelegate>,
  input: {
    global?: string[];
    project?: string[];
    member?: string[];
  }
) {
  const global = input.global ?? [];
  const project = input.project ?? [];
  tx.userPosition.findMany
    .mockResolvedValueOnce(
      global.map((roleKey) => ({
        positionId: `position-global-${roleKey}`,
        projectId: null
      }))
    )
    .mockResolvedValueOnce(
      project.map((roleKey) => ({
        positionId: `position-project-${roleKey}`,
        projectId: "project-1"
      }))
    );
  tx.projectMember.findMany.mockResolvedValue(
    (input.member ?? []).map((positionKey) => ({ positionKey }))
  );
  tx.position.findMany.mockResolvedValue([
    ...global.map((key) => ({
      id: `position-global-${key}`,
      key
    })),
    ...project.map((key) => ({
      id: `position-project-${key}`,
      key
    }))
  ]);
}

function role(tx: ReturnType<typeof transactionDelegate>, roleKey: string) {
  roles(tx, {
    [CANONICAL_GLOBAL_ROLES.has(roleKey) ? "global" : "project"]: [
      roleKey
    ]
  });
}

function harness() {
  const tx = transactionDelegate();
  const prisma = {
    $transaction: jest.fn(
      async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
    ),
    spotProcurementPaymentExecution: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null)
    },
    spotProcurementPaymentExecutionVoucher: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([])
    },
    spotProcurementPayment: {
      findUnique: jest.fn()
    }
  };
  const audit = {
    record: jest.fn((client: typeof tx, input: object) =>
      client.auditLog.create({ data: input })
    )
  };
  const pilot = { assertEnabled: jest.fn() };
  const balance = {
    suggestion: jest.fn().mockResolvedValue({
      availableBalanceAmountCents: "0",
      suggestedBalanceAmountCents: "0"
    }),
    suggestionWithClient: jest.fn().mockResolvedValue({
      availableBalanceAmountCents: "0",
      suggestedBalanceAmountCents: "0"
    }),
    reserve: jest.fn().mockResolvedValue({
      reservationId: null,
      amountCents: 0n
    }),
    releaseReservation: jest.fn().mockResolvedValue({
      released: false,
      amountCents: 0n
    }),
    releaseForShortage: jest.fn().mockResolvedValue({
      releasedAmountCents: 0n,
      remainingAmountCents: 0n,
      status: "released"
    })
  };
  const auth = {
    confirmPassword: jest.fn().mockResolvedValue(undefined)
  };
  const files = {
    assertCanDownloadFileById: jest.fn().mockResolvedValue(undefined),
    assertFileHasNoBusinessBinding: jest.fn().mockResolvedValue({
      id: "file-voucher",
      uploadedByUserId: "finance-1",
      storageStatus: "active"
    }),
    assertCanDownloadFile: jest.fn().mockResolvedValue({
      id: "file-voucher",
      storageStatus: "active"
    })
  };
  const approvalForms = {
    tryRefreshLatestForBusiness: jest.fn().mockResolvedValue(undefined)
  };
  const closure = {
    recalculateAndClose: jest.fn().mockResolvedValue({ closed: false })
  };
  const projectFunding = {
    lockFundingContext: jest.fn().mockResolvedValue(undefined),
    allocateExecution: jest.fn().mockResolvedValue({
      kind: "allocated",
      projectCashAmountCents: 4_000n,
      financingQuotaAmountCents: 0n,
      allocations: [
        {
          sourceType: "project_cash",
          sourceId: null,
          amountCents: 4_000n
        }
      ]
    })
  };
  const service = Reflect.construct(SpotProcurementPaymentService, [
    prisma,
    audit,
    pilot,
    balance,
    auth,
    files,
    approvalForms,
    closure,
    projectFunding
  ]) as SpotProcurementPaymentService;
  return {
    service,
    prisma,
    tx,
    audit,
    pilot,
    balance,
    auth,
    files,
    approvalForms,
    closure,
    projectFunding
  };
}

function chairmanSelfReviewHarness() {
  const current = harness();
  current.tx.$queryRaw
    .mockResolvedValueOnce([version])
    .mockResolvedValueOnce([
      {
        ...draftPayment,
        status: "approval_pending",
        submittedAt: new Date()
      }
    ])
    .mockResolvedValueOnce([
      {
        id: "approval-1",
        status: "approval_pending",
        currentNodeIndex: 0,
        applicantUserId: "leader-1",
        frozenNodes: [
          {
            name: "董事长或总经理审批",
            mode: "any",
            roleKeys: ["chairman", "general_manager"]
          }
        ]
      }
    ]);
  roles(current.tx, { global: ["chairman"] });
  return current;
}

function expectNoPaymentReviewWrites(
  current: ReturnType<typeof harness>
) {
  expect(current.balance.releaseReservation).not.toHaveBeenCalled();
  expect(current.tx.approvalActionLog.create).not.toHaveBeenCalled();
  expect(current.tx.approvalInstance.update).not.toHaveBeenCalled();
  expect(current.tx.spotProcurementPayment.update).not.toHaveBeenCalled();
  expect(current.tx.spotProcurementPayment.create).not.toHaveBeenCalled();
  expect(current.audit.record).not.toHaveBeenCalled();
}

function realPaymentReviewHarness() {
  const current = harness();
  const submitted = {
    ...draftPayment,
    status: "approval_pending",
    paymentPath: "supplier_direct",
    paymentMethod: "bank_transfer",
    paymentType: "company_direct",
    merchantNameSnapshot: "北京某某商贸",
    merchantPayeeMismatchNote: "商户委托关联公司收款",
    payeePartyId: null,
    payeeNameSnapshot: "北京某某供应链",
    payeeAccountNameSnapshot: "北京某某供应链",
    payeeBankNameSnapshot: "中国建设银行",
    payeeBankAccountSnapshot: "6222000012345678",
    payerCompanyEntityId: "company-1",
    payerCompanyNameSnapshot: "云南建工集团",
    payerUnifiedSocialCreditCodeSnapshot: "91530000TEST000001",
    approvalAmountCents: 10_000n,
    primaryPaymentChannelId: "channel-old-primary",
    submittedAt: new Date("2026-07-20T02:00:00.000Z")
  };
  current.tx.$queryRaw
    .mockResolvedValueOnce([version])
    .mockResolvedValueOnce([submitted])
    .mockResolvedValueOnce([
      {
        id: "approval-1",
        status: "approval_pending",
        currentNodeIndex: 1,
        applicantUserId: "material-1",
        frozenNodes: [
          {
            name: "综合部主管审批",
            mode: "any",
            roleKeys: ["comprehensive_director"],
            approvedRoleKeys: ["comprehensive_director"]
          },
          {
            name: "项目经理审批",
            mode: "any",
            roleKeys: ["project_manager"]
          },
          {
            name: "财务主管审批",
            mode: "any",
            roleKeys: ["finance_director"]
          }
        ]
      }
    ]);
  roles(current.tx, { project: ["project_manager"] });
  return { ...current, submitted };
}

function queueActivePaymentApprovalSignature(
  queryRaw: jest.Mock,
  actorUserId: string
) {
  queryRaw
    .mockResolvedValueOnce([{
name: "签批人甲", id: actorUserId, isActive: true }])
    .mockResolvedValueOnce([
      {
        id: "payment-signature-version-1",
        fileId: "payment-signature-file-1",
        contentSha256: "a".repeat(64)
      }
    ])
    .mockResolvedValueOnce([
      {
        id: "payment-signature-file-1",
        contentSha256: "a".repeat(64),
        storageStatus: "active"
      }
    ]);
}

function validDraftInput(): UpdateSpotProcurementPaymentDraftDto {
  return {
    settlementAmountCents: "8000",
    supplierBalanceAmountCents: "3000",
    companyPaymentAmountCents: "5000",
    paymentPath: "supplier_direct",
    paymentMethod: "bank_transfer",
    payeeAccountName: "北京某某商贸",
    payeeBankName: "中国建设银行",
    payeeBankAccount: "622200001",
    expectedPaymentAt: "2026-07-20T00:00:00.000Z",
    paymentNote: "第一期付款",
    supportingAttachmentFileId: "file-support"
  };
}

function completePayment(
  overrides: Record<string, unknown> = {}
) {
  return {
    ...draftPayment,
    paymentPath: "supplier_direct",
    paymentMethod: "bank_transfer",
    payeeAccountNameSnapshot: "北京某某商贸",
    payeeBankNameSnapshot: "中国建设银行",
    payeeBankAccountSnapshot: "622200001",
    expectedPaymentAt: new Date("2026-07-20T00:00:00.000Z"),
    paymentNote: "第一期付款",
    supportingAttachmentFileId: "file-support",
    ...overrides
  };
}

function approvedExecutionPayment(
  overrides: Record<string, unknown> = {}
) {
  return completePayment({
    status: "approved_pending_payment",
    submittedAt: new Date("2026-07-16T00:00:00.000Z"),
    approvedAt: new Date("2026-07-16T01:00:00.000Z"),
    ...overrides
  });
}

function validExecutionInput(
  overrides: Partial<RecordSpotProcurementPaymentDto> = {}
): RecordSpotProcurementPaymentDto {
  return {
    amountCents: "4000",
    paidAt: new Date(Date.now() - 60_000).toISOString(),
    paymentMethod: "bank_transfer",
    voucherFileId: "file-voucher",
    idempotencyKey: "spot-execution-key-1",
    confirmationPassword: "Current@123",
    ...overrides
  };
}

function executionHarness(
  options: {
    payment?: ReturnType<typeof approvedExecutionPayment>;
    requestProtocolVersion?: number;
    receipts?: bigint[];
    activeExecutions?: Array<{ id: string; amountCents: bigint }>;
    projectRoles?: string[];
    globalRoles?: string[];
  } = {}
) {
  const current = harness();
  const payment =
    options.payment ?? approvedExecutionPayment();
  const activeExecutions = options.activeExecutions ?? [];
  current.tx.$queryRaw
    .mockResolvedValueOnce([{ ...version, requestProtocolVersion: options.requestProtocolVersion ?? 1 }])
    .mockResolvedValueOnce([payment])
    .mockResolvedValueOnce(activeExecutions);
  current.tx.spotProcurementPayment.findUnique.mockResolvedValue({
    id: payment.id,
    projectId: payment.projectId
  });
  roles(current.tx, {
    project: options.projectRoles ?? ["finance_staff"],
    global: options.globalRoles ?? []
  });
  current.tx.fileObject.findUnique.mockResolvedValue({
    id: "file-voucher",
    storageStatus: "active",
    uploadedByUserId: "other-user"
  });
  current.tx.fileObject.findMany.mockResolvedValue([
    {
      id: "file-voucher",
      storageStatus: "active",
      uploadedByUserId: "other-user"
    }
  ]);
  current.tx.projectReceipt.findMany.mockResolvedValue(
    (options.receipts ?? [10_000n]).map((amountCents) => ({
      amountCents
    }))
  );
  current.tx.paymentRequest.findMany.mockResolvedValue([]);
  current.tx.projectExpenseRequest.findMany.mockResolvedValue([]);
  current.tx.spotProcurementPayment.findMany.mockResolvedValue([
    payment
  ]);
  current.tx.spotProcurementPaymentExecution.findUnique.mockResolvedValue(
    null
  );
  current.tx.spotProcurementPaymentExecution.findFirst.mockResolvedValue(
    null
  );
  current.tx.spotProcurementPaymentExecution.create.mockResolvedValue({
    id: "execution-1",
    paymentId: payment.id,
    amountCents: 4_000n,
    paidAt: new Date(
      validExecutionInput().paidAt
    ),
    paymentMethod: "bank_transfer",
    paymentChannelId: null,
    executedByUserId: "finance-1",
    voucherFileId: "file-voucher",
    idempotencyKey: "spot-execution-key-1",
    voidedAt: null,
    voidedByUserId: null,
    voidReason: null,
    createdAt: new Date()
  });
  current.tx.spotProcurementPayment.updateMany.mockResolvedValue({
    count: 1
  });
  return { ...current, payment };
}

async function validationErrors(
  value: unknown,
  metatype:
    | typeof UpdateSpotProcurementPaymentDraftDto
    | typeof RecordSpotProcurementPaymentDto
    | typeof ReviewSpotProcurementPaymentDto
) {
  try {
    await createApiValidationPipe().transform(value, {
      type: "body",
      metatype
    });
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return (error as BadRequestException).getResponse() as {
      message: string;
      errors: string[];
    };
  }
  throw new Error("Expected validation to fail");
}

describe("SpotProcurementPaymentController", () => {
  it("exposes independent payment routes with exact project-role actions", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, SpotProcurementPaymentController)
    ).toBe("spot-procurement-payments");
    const expectations = [
      ["list", RequestMethod.GET, "/", undefined],
      ["detail", RequestMethod.GET, ":paymentId", undefined],
      ["dutySmsStatus", RequestMethod.GET, ":paymentId/duty-sms", "spot_procurement.payment.execute"],
      ["retryDutySms", RequestMethod.POST, ":paymentId/duty-sms/retry", "spot_procurement.payment.execute"],
      [
        "updateDraft",
        RequestMethod.PATCH,
        ":paymentId/draft",
        undefined
      ],
      [
        "submit",
        RequestMethod.POST,
        ":paymentId/submission",
        undefined
      ],
      [
        "abandonDraft",
        RequestMethod.POST,
        ":paymentId/abandonment",
        undefined
      ],
      [
        "review",
        RequestMethod.POST,
        ":paymentId/approval",
        "spot_procurement.payment.approve"
      ],
      [
        "withdrawApproval",
        RequestMethod.POST,
        ":paymentId/approval-withdrawal",
        undefined
      ],
      [
        "recordExecution",
        RequestMethod.POST,
        ":paymentId/executions",
        "spot_procurement.payment.execute"
      ]
    ] as const;

    for (const [method, requestMethod, path, action] of expectations) {
      const target = SpotProcurementPaymentController.prototype[
        method
      ] as unknown as object;
      expect(Reflect.getMetadata(METHOD_METADATA, target)).toBe(requestMethod);
      expect(Reflect.getMetadata(PATH_METADATA, target)).toBe(path);
      expect(Reflect.getMetadata(REQUIRED_PROJECT_ACTION_KEY, target)).toBe(
        action
      );
    }
    expect(SpotProcurementPaymentController.prototype).not.toHaveProperty(
      "executeSupplierBalance"
    );
  });

  it("validates the payment draft abandonment reason and rejects client provenance", async () => {
    const pipe = createApiValidationPipe();
    await expect(
      pipe.transform(
        {
          expectedUpdatedAt: "2026-07-20T08:00:00.000Z",
          reason: "采购条件变化"
        },
        { type: "body", metatype: AbandonSpotProcurementPaymentDraftDto }
      )
    ).resolves.toEqual({
      expectedUpdatedAt: "2026-07-20T08:00:00.000Z",
      reason: "采购条件变化"
    });
    await expect(
      pipe.transform(
        {
          expectedUpdatedAt: "2026-07-20T08:00:00.000Z",
          reason: "放弃",
          draftOrigin: "manual_recreate",
          sourcePaymentId: "forged"
        },
        { type: "body", metatype: AbandonSpotProcurementPaymentDraftDto }
      )
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe("Spot procurement payment DTOs", () => {
  it("accepts canonical string cents and rejects unknown or numeric amount fields", async () => {
    const unknown = await validationErrors(
      { ...validDraftInput(), unknown: true },
      UpdateSpotProcurementPaymentDraftDto
    );
    const numeric = await validationErrors(
      { ...validDraftInput(), settlementAmountCents: 8000 },
      UpdateSpotProcurementPaymentDraftDto
    );

    expect(unknown.errors).toContain("提交内容包含系统暂不支持的字段，请刷新页面后重试");
    expect(numeric.errors).toContain("本次结算金额格式不正确");
  });

  it("does not accept a client-authored balance override reason", async () => {
    const response = await validationErrors(
      { ...validDraftInput(), balanceOverrideReason: "本次不用余额" },
      UpdateSpotProcurementPaymentDraftDto
    );
    expect(response.errors).toContain(
      "提交内容包含系统暂不支持的字段，请刷新页面后重试"
    );
  });

  it("limits payment review decisions and comment shape at runtime", async () => {
    const pipe = createApiValidationPipe();
    const invalidDecision = await validationErrors(
      { decision: "invalid_decision" },
      ReviewSpotProcurementPaymentDto
    );
    const invalidCommentType = await validationErrors(
      { decision: "approve", comment: 1 },
      ReviewSpotProcurementPaymentDto
    );
    const overlongComment = await validationErrors(
      { decision: "approve", comment: "审".repeat(501) },
      ReviewSpotProcurementPaymentDto
    );
    const overlongWhitespace = await validationErrors(
      { decision: "approve", comment: " ".repeat(501) },
      ReviewSpotProcurementPaymentDto
    );
    const overlongAstral = await validationErrors(
      { decision: "approve", comment: "🚀".repeat(501) },
      ReviewSpotProcurementPaymentDto
    );

    expect(invalidDecision.errors).toContain("付款审批决定不正确");
    expect(invalidCommentType.errors).toContain("审批意见必须是文字");
    expect(overlongComment.errors).toContain("审批意见不能超过 500 个字符");
    expect(overlongWhitespace.errors).toContain("审批意见不能超过 500 个字符");
    expect(overlongAstral.errors).toContain("审批意见不能超过 500 个字符");
    await expect(
      pipe.transform(
        { decision: "approve", comment: " ".repeat(500) },
        { type: "body", metatype: ReviewSpotProcurementPaymentDto }
      )
    ).resolves.toEqual(
      expect.objectContaining({ comment: " ".repeat(500) })
    );
    await expect(
      pipe.transform(
        { decision: "approve", comment: "🚀".repeat(500) },
        { type: "body", metatype: ReviewSpotProcurementPaymentDto }
      )
    ).resolves.toEqual(
      expect.objectContaining({ comment: "🚀".repeat(500) })
    );
  });

  it("accepts non-negative integer expectedNodeIndex on review DTO and rejects invalid coordinates", async () => {
    const pipe = createApiValidationPipe();
    await expect(
      pipe.transform(
        { decision: "approve" },
        { type: "body", metatype: ReviewSpotProcurementPaymentDto }
      )
    ).resolves.toMatchObject({ decision: "approve" });
    await expect(
      pipe.transform(
        { decision: "approve", expectedNodeIndex: 0 },
        { type: "body", metatype: ReviewSpotProcurementPaymentDto }
      )
    ).resolves.toMatchObject({ decision: "approve", expectedNodeIndex: 0 });
    await expect(
      pipe.transform(
        { decision: "return_to_applicant", comment: "需补充说明", expectedNodeIndex: 2 },
        { type: "body", metatype: ReviewSpotProcurementPaymentDto }
      )
    ).resolves.toMatchObject({ expectedNodeIndex: 2 });

    const negative = await validationErrors(
      { decision: "approve", expectedNodeIndex: -1 },
      ReviewSpotProcurementPaymentDto
    );
    const decimal = await validationErrors(
      { decision: "approve", expectedNodeIndex: 1.5 },
      ReviewSpotProcurementPaymentDto
    );
    const stringVal = await validationErrors(
      { decision: "approve", expectedNodeIndex: "1" },
      ReviewSpotProcurementPaymentDto
    );
    const nullVal = await validationErrors(
      { decision: "approve", expectedNodeIndex: null },
      ReviewSpotProcurementPaymentDto
    );

    expect(negative.errors).toContain("预期审批节点不能小于 0");
    expect(decimal.errors).toContain("预期审批节点必须是整数");
    expect(stringVal.errors).toContain("预期审批节点必须是整数");
    expect(nullVal.errors).toContain("预期审批节点必须是整数");
  });

  it("lets blank A5 comments cross the global validation boundary for service normalization", async () => {
    const pipe = createApiValidationPipe();
    const approve = await pipe.transform(
      { decision: "approve", comment: "   " },
      { type: "body", metatype: ReviewSpotProcurementPaymentDto }
    );
    const approveHarness = realPaymentReviewHarness();
    queueActivePaymentApprovalSignature(
      approveHarness.tx.$queryRaw,
      "project-manager-1"
    );

    await approveHarness.service.review(
      "payment-1",
      "project-manager-1",
      approve
    );
    expect(
      approveHarness.tx.approvalActionLog.create
    ).toHaveBeenCalledWith({
      data: expect.objectContaining({ comment: "同意" })
    });

    const returned = await pipe.transform(
      { decision: "return_to_applicant", comment: "   " },
      { type: "body", metatype: ReviewSpotProcurementPaymentDto }
    );
    const returnHarness = realPaymentReviewHarness();
    await expect(
      returnHarness.service.review(
        "payment-1",
        "project-manager-1",
        returned
      )
    ).rejects.toEqual(
      new BadRequestException("退回付款申请时必须填写原因")
    );
    expectNoPaymentReviewWrites(returnHarness);
  });

  it("validates the finance-return adjusted balance as canonical string cents", async () => {
    const numeric = await validationErrors(
      {
        decision: "return_to_applicant",
        comment: "本次减少余额抵扣",
        adjustedSupplierBalanceAmountCents: 1000
      },
      ReviewSpotProcurementPaymentDto
    );
    const negative = await validationErrors(
      {
        decision: "return_to_applicant",
        comment: "本次减少余额抵扣",
        adjustedSupplierBalanceAmountCents: "-1"
      },
      ReviewSpotProcurementPaymentDto
    );

    expect(numeric.errors).toContain("调整后的供应商余额抵扣金额格式不正确");
    expect(negative.errors).toContain(
      "调整后的供应商余额抵扣金额必须按分填写为 0 或更大的整数"
    );
  });

  it("accepts controlled self-review confirmation fields and enforces Unicode limits", async () => {
    const valid = await createApiValidationPipe().transform(
      {
        decision: "approve",
        selfReviewReason: "  项目紧急且由本人发起  ",
        confirmationPassword: "Current@123"
      },
      {
        type: "body",
        metatype: ReviewSpotProcurementPaymentDto
      }
    );
    expect(valid).toEqual(
      expect.objectContaining({
        selfReviewReason: "  项目紧急且由本人发起  ",
        confirmationPassword: "Current@123"
      })
    );

    const longReason = await validationErrors(
      {
        decision: "approve",
        selfReviewReason: "原".repeat(501)
      },
      ReviewSpotProcurementPaymentDto
    );
    const longPassword = await validationErrors(
      {
        decision: "approve",
        confirmationPassword: "密".repeat(257)
      },
      ReviewSpotProcurementPaymentDto
    );
    expect(longReason.errors).toContain("自审原因不能超过 500 个字符");
    expect(longPassword.errors).toContain("当前密码格式不正确");
  });

  it("validates actual payment facts as a strict canonical DTO", async () => {
    const paidAt = new Date(Date.now() - 1_000).toISOString();
    await expect(
      createApiValidationPipe().transform(
        {
          amountCents: "100",
          paidAt,
          paymentMethod: "cash",
          voucherFileId: "file-voucher",
          idempotencyKey: "spot-execution-1",
          confirmationPassword: "Current@123"
        },
        {
          type: "body",
          metatype: RecordSpotProcurementPaymentDto
        }
      )
    ).resolves.toEqual(
      expect.objectContaining({
        amountCents: "100",
        paymentMethod: "cash",
        idempotencyKey: "spot-execution-1"
      })
    );

    const unknown = await validationErrors(
      {
        amountCents: "100",
        paidAt,
        paymentMethod: "cash",
        voucherFileId: "file-voucher",
        idempotencyKey: "spot-execution-1",
        confirmationPassword: "Current@123",
        invoiceMode: "no_invoice"
      },
      RecordSpotProcurementPaymentDto
    );
    const numeric = await validationErrors(
      {
        amountCents: 100,
        paidAt,
        paymentMethod: "cash",
        voucherFileId: "file-voucher",
        idempotencyKey: "spot-execution-1",
        confirmationPassword: "Current@123"
      },
      RecordSpotProcurementPaymentDto
    );
    const badMethod = await validationErrors(
      {
        amountCents: "100",
        paidAt,
        paymentMethod: "invoice",
        voucherFileId: "file-voucher",
        idempotencyKey: "spot-execution-1",
        confirmationPassword: "Current@123"
      },
      RecordSpotProcurementPaymentDto
    );
    const longPassword = await validationErrors(
      {
        amountCents: "100",
        paidAt,
        paymentMethod: "cash",
        voucherFileId: "file-voucher",
        idempotencyKey: "spot-execution-1",
        confirmationPassword: "密".repeat(257)
      },
      RecordSpotProcurementPaymentDto
    );

    expect(unknown.errors).toContain("提交内容包含系统暂不支持的字段，请刷新页面后重试");
    expect(numeric.errors).toContain("实付金额格式不正确");
    expect(badMethod.errors).toContain("实际付款方式不正确");
    expect(longPassword.errors).toContain("当前密码不能超过 256 个字符");
  });
});

describe("SpotProcurementPaymentService", () => {
  it("deletes an unsubmitted handler draft, releases only the residual reservation, and retains files", async () => {
    const { service, tx, balance } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([draftPayment])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ paymentId: "payment-1", amountCents: 100n, releasedAmountCents: 40n, status: "reserved" }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ deleted: true }]);
    role(tx, "material_staff");
    tx.spotProcurementPayment.updateMany.mockResolvedValue({ count: 1 });

    await expect(
      service.abandonDraft("payment-1", "material-1", {
        expectedUpdatedAt: draftPayment.updatedAt.toISOString(),
        reason: "  采购条件变化  "
      })
    ).resolves.toMatchObject({
      id: "payment-1",
      status: "deleted",
      deleted: true
    });

    expect(balance.releaseForShortage).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        paymentId: "payment-1",
        expectedReservedAmountCents: 100n,
        releaseAmountCents: 60n
      })
    );
    expect(tx.spotProcurementPayment.updateMany).not.toHaveBeenCalled();
    expect(tx.$queryRaw.mock.calls.some(([query]) => query.strings.join("").includes("jg_delete_unsubmitted_spot_payment"))).toBe(true);
    expect((tx as Record<string, unknown>).fileObject).toBeDefined();
  });

  it("blocks abandonment after any execution history without changing the draft", async () => {
    const { service, tx } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([draftPayment])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ paymentId: "payment-1" }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    role(tx, "material_staff");

    await expect(
      service.abandonDraft("payment-1", "material-1", {
        expectedUpdatedAt: draftPayment.updatedAt.toISOString(),
        reason: "不再付款"
      })
    ).rejects.toThrow("已形成实际付款历史");
    expect(tx.spotProcurementPayment.updateMany).not.toHaveBeenCalled();
  });

  it("rejects a stale browser abandonment before locking downstream facts or releasing balance", async () => {
    const { service, tx, balance } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([draftPayment]);
    role(tx, "material_staff");

    await expect(
      service.abandonDraft("payment-1", "material-1", {
        expectedUpdatedAt: "2026-07-20T08:00:01.000Z",
        reason: "旧标签页放弃"
      })
    ).rejects.toThrow("付款草稿已被更新，请刷新后重试");

    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(balance.releaseForShortage).not.toHaveBeenCalled();
    expect(tx.spotProcurementPayment.updateMany).not.toHaveBeenCalled();
  });

  it("returns an already invalidated handler draft idempotently before checking the stale CAS timestamp", async () => {
    const { service, tx, balance } = harness();
    const invalidatedAt = new Date("2026-07-20T08:05:00.000Z");
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        {
          ...draftPayment,
          status: "invalidated",
          invalidatedAt,
          invalidatedByUserId: "material-1",
          invalidatedReason: "采购条件变化",
          updatedAt: invalidatedAt
        }
      ]);
    role(tx, "material_staff");

    await expect(
      service.abandonDraft("payment-1", "material-1", {
        expectedUpdatedAt: draftPayment.updatedAt.toISOString(),
        reason: "网络重试"
      })
    ).resolves.toMatchObject({
      status: "invalidated",
      invalidatedAt: invalidatedAt.toISOString(),
      invalidatedReason: "采购条件变化",
      updatedAt: invalidatedAt.toISOString()
    });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(balance.releaseForShortage).not.toHaveBeenCalled();
    expect(tx.spotProcurementPayment.updateMany).not.toHaveBeenCalled();
  });

  it("recreates an amount-free A5 as a blank zero draft without legacy balance or capacity queries", async () => {
    const { service, tx, balance, audit } = harness();
    const amountFreeVersion = { ...version, totalAmountCents: null };
    const source = { ...draftPayment, status: "invalidated", invalidatedAt: new Date(), settlementAmountCents: 99n };
    tx.$queryRaw
      .mockResolvedValueOnce([amountFreeVersion])
      .mockResolvedValueOnce([source])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    role(tx, "material_staff");
    tx.spotProcurementPayment.create.mockResolvedValue({
      ...draftPayment,
      id: "payment-2",
      code: "LXCG-001-V1-P002",
      settlementAmountCents: 0n,
      companyPaymentAmountCents: 0n,
      payeePartyId: null,
      payeeNameSnapshot: null,
      draftOrigin: "manual_recreate",
      sourcePaymentId: "payment-1"
    });

    await expect(service.recreateDraft("procurement-1", "material-1")).resolves.toMatchObject({
      id: "payment-2",
      settlementAmountCents: "0",
      companyPaymentAmountCents: "0",
      draftOrigin: "manual_recreate",
      sourcePaymentId: "payment-1"
    });
    expect(tx.spotProcurementPayment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        settlementAmountCents: 0n,
        supplierBalanceAmountCents: 0n,
        companyPaymentAmountCents: 0n,
        paymentType: null,
        paymentMethod: null,
        payeePartyId: null,
        payeeNameSnapshot: null,
        supportingAttachmentFileId: null,
        merchantPaymentProofFileId: null,
        draftOrigin: "manual_recreate",
        sourcePaymentId: "payment-1"
      })
    });
    expect(balance.suggestionWithClient).not.toHaveBeenCalled();
    expect(tx.spotProcurementDiscrepancy.findFirst).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: "spot_procurement.payment.draft.recreate" })
    );
  });

  it("refuses a second active draft during recreation", async () => {
    const { service, tx } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([{ ...version, totalAmountCents: null }])
      .mockResolvedValueOnce([{ ...draftPayment, status: "invalidated" }, { ...draftPayment, id: "active-2" }]);
    role(tx, "material_staff");
    await expect(service.recreateDraft("procurement-1", "material-1")).rejects.toThrow(
      "已存在活动付款草稿或申请"
    );
    expect(tx.spotProcurementPayment.create).not.toHaveBeenCalled();
  });

  it("selects the newest invalidated source and breaks equal timestamps by id without changing id lock order", async () => {
    const { service, tx } = harness();
    const invalidatedAt = new Date("2026-07-20T09:00:00.000Z");
    const lowerId = {
      ...draftPayment,
      id: "payment-a",
      status: "invalidated",
      invalidatedAt
    };
    const higherId = {
      ...draftPayment,
      id: "payment-z",
      code: "LXCG-001-V1-P002",
      status: "invalidated",
      invalidatedAt
    };
    tx.$queryRaw
      .mockResolvedValueOnce([{ ...version, totalAmountCents: null }])
      .mockResolvedValueOnce([lowerId, higherId])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    role(tx, "material_staff");
    tx.spotProcurementPayment.create.mockResolvedValue({
      ...draftPayment,
      id: "payment-new",
      draftOrigin: "manual_recreate",
      sourcePaymentId: "payment-z"
    });

    await service.recreateDraft("procurement-1", "material-1");

    expect(tx.spotProcurementPayment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ sourcePaymentId: "payment-z" })
    });
    const paymentLockSql = tx.$queryRaw.mock.calls[1]?.[0] as {
      strings?: readonly string[];
    };
    expect(paymentLockSql.strings?.join(" ")).toContain('ORDER BY "id"');
  });
  it.each([
    { name: "中间草稿", liveCodes: ["LXCG-001-V1-P002"], deletedCodes: ["LXCG-001-V1-P001"], expected: "LXCG-001-V1-P003" },
    { name: "末尾草稿", liveCodes: ["LXCG-001-V1-P001"], deletedCodes: ["LXCG-001-V1-P002"], expected: "LXCG-001-V1-P003" },
    { name: "全部草稿", liveCodes: [], deletedCodes: ["LXCG-001-V1-P003"], expected: "LXCG-001-V1-P004" },
    { name: "超过四位序号", liveCodes: [], deletedCodes: ["LXCG-001-V1-P10000"], expected: "LXCG-001-V1-P10001" },
    { name: "其他版本保留独立编号", liveCodes: ["LXCG-001-V1-P002"], deletedCodes: ["LXCG-001-V2-P10000"], expected: "LXCG-001-V1-P003" }
  ])("删除$name后新建付款不冲突或复用审计编号", async ({ liveCodes, deletedCodes, expected }) => {
    const { service, tx } = harness();
    tx.$queryRaw.mockResolvedValueOnce([version]).mockResolvedValueOnce(liveCodes.map((code, index) => ({ ...draftPayment, id: `live-${index}`, code })));
    role(tx, "material_staff");
    tx.auditLog.findMany.mockResolvedValue(deletedCodes.map(code => ({ metadata: { code, procurementId: version.procurementId } })));
    tx.spotProcurementPayment.create.mockImplementation(async ({ data }) => ({ ...draftPayment, ...data }));
    await service.createNextDraft(version.procurementId, "material-1");
    expect(tx.spotProcurementPayment.create).toHaveBeenCalledWith({ data: expect.objectContaining({ code: expected }) });
  });

  it("删除审计缺失编号时拒绝分配，避免复用不可追溯的付款编号", async () => {
    const { service, tx } = harness();
    tx.$queryRaw.mockResolvedValueOnce([version]).mockResolvedValueOnce([]);
    role(tx, "material_staff");
    tx.auditLog.findMany.mockResolvedValue([{ metadata: { procurementId: version.procurementId } }]);
    tx.spotProcurementPayment.create.mockImplementation(async ({ data }) => ({ ...draftPayment, ...data }));
    await expect(service.createNextDraft(version.procurementId, "material-1")).rejects.toThrow("付款编号审计不完整");
    expect(tx.spotProcurementPayment.create).not.toHaveBeenCalled();
  });

  it("creates a smaller subsequent draft for the frozen handler without occupying capacity", async () => {
    const { service, prisma, tx, balance } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        {
          ...draftPayment,
          status: "approval_pending",
          settlementAmountCents: 6_000n,
          companyPaymentAmountCents: 6_000n
        }
    ]);
    role(tx, "material_staff");
    balance.suggestionWithClient.mockResolvedValue({
      availableBalanceAmountCents: "1500",
      suggestedBalanceAmountCents: "1500"
    });
    tx.spotProcurementPayment.create.mockResolvedValue({
      ...draftPayment,
      id: "payment-2",
      code: "LXCG-001-V1-P002",
      settlementAmountCents: 4_000n,
      supplierBalanceAmountCents: 1_500n,
      companyPaymentAmountCents: 2_500n
    });

    const result = await service.createNextDraft(
      "procurement-1",
      "material-1"
    );

    expect(result).toEqual(
      expect.objectContaining({
        id: "payment-2",
        status: "draft",
        settlementAmountCents: "4000",
        supplierBalanceAmountCents: "1500",
        companyPaymentAmountCents: "2500",
        handlerUserId: "material-1"
      })
    );
    expect(tx.spotProcurementPayment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        settlementAmountCents: 4_000n,
        supplierBalanceAmountCents: 1_500n,
        companyPaymentAmountCents: 2_500n,
        paymentNote: null,
        supportingAttachmentFileId: null
      })
    });
    expect(balance.reserve).not.toHaveBeenCalled();
    expect(prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );
  });

  it("does not count other drafts when suggesting the next draft amount", async () => {
    const { service, tx, balance } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        {
          ...draftPayment,
          settlementAmountCents: 10_000n,
          status: "draft"
        }
      ]);
    role(tx, "material_staff");
    balance.suggestionWithClient.mockResolvedValue({
      availableBalanceAmountCents: "0",
      suggestedBalanceAmountCents: "0"
    });
    tx.spotProcurementPayment.create.mockResolvedValue({
      ...draftPayment,
      id: "payment-2",
      code: "LXCG-001-V1-P002"
    });

    await service.createNextDraft("procurement-1", "material-1");

    expect(tx.spotProcurementPayment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        settlementAmountCents: 10_000n,
        companyPaymentAmountCents: 10_000n
      })
    });
  });

  it("uses the confirmed actual cost as the remaining payment capacity after a shortage", async () => {
    const { service, tx, balance } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        {
          ...draftPayment,
          status: "approved_pending_payment",
          settlementAmountCents: 6_000n,
          companyPaymentAmountCents: 6_000n
        }
      ]);
    tx.spotProcurementDiscrepancy.findFirst.mockResolvedValue({
      procurementVersionId: "version-1",
      status: "resolved",
      actualCostCentsSnapshot: 8_000n
    });
    role(tx, "material_staff");
    balance.suggestionWithClient.mockResolvedValue({
      availableBalanceAmountCents: "0",
      suggestedBalanceAmountCents: "0"
    });
    tx.spotProcurementPayment.create.mockResolvedValue({
      ...draftPayment,
      id: "payment-2",
      code: "LXCG-001-V1-P002",
      settlementAmountCents: 2_000n,
      companyPaymentAmountCents: 2_000n
    });

    await service.createNextDraft(
      "procurement-1",
      "material-1"
    );

    expect(tx.spotProcurementPayment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        settlementAmountCents: 2_000n,
        companyPaymentAmountCents: 2_000n
      })
    });
  });

  it("updates a supplier-direct draft and locks its payee to the frozen supplier", async () => {
    const { service, tx } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([draftPayment]);
    role(tx, "material_staff");
    tx.fileObject.findMany.mockResolvedValue([
      {
        id: "file-support",
        storageStatus: "active",
        uploadedByUserId: "material-1"
      }
    ]);
    tx.spotProcurementPayment.update.mockResolvedValue({
      ...draftPayment,
      ...validDraftInput(),
      settlementAmountCents: 8_000n,
      supplierBalanceAmountCents: 3_000n,
      companyPaymentAmountCents: 5_000n,
      paymentPath: "supplier_direct",
      payeePartyId: "party-1",
      payeeUserId: null,
      payeeNameSnapshot: "北京某某商贸"
    });

    await service.updateDraft(
      "payment-1",
      "material-1",
      validDraftInput()
    );

    expect(tx.spotProcurementPayment.update).toHaveBeenCalledWith({
      where: { id: "payment-1" },
      data: expect.objectContaining({
        payeePartyId: "party-1",
        payeeUserId: null,
        payeeNameSnapshot: "北京某某商贸",
        settlementAmountCents: 8_000n,
        supplierBalanceAmountCents: 3_000n,
        companyPaymentAmountCents: 5_000n
      })
    });
  });

  it("locks reimbursement payee to the handler and requires a real merchant proof uploaded by the handler", async () => {
    const { service, tx } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([draftPayment]);
    role(tx, "material_staff");
    tx.fileObject.findMany.mockResolvedValue([
      {
        id: "proof-1",
        storageStatus: "active",
        uploadedByUserId: "someone-else"
      }
    ]);

    await expect(
      service.updateDraft("payment-1", "material-1", {
        ...validDraftInput(),
        paymentPath: "handler_reimbursement",
        supportingAttachmentFileId: null,
        merchantPaymentProofFileId: "proof-1"
      })
    ).rejects.toEqual(
      new ForbiddenException("商家付款证明必须由采购经办人本人上传")
    );
    expect(tx.spotProcurementPayment.update).not.toHaveBeenCalled();
  });

  it("allows a zero-company-payment balance-only draft without bank account but keeps supplier payee", async () => {
    const { service, tx } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([draftPayment]);
    role(tx, "material_staff");
    tx.spotProcurementPayment.update.mockResolvedValue({
      ...draftPayment,
      settlementAmountCents: 5_000n,
      supplierBalanceAmountCents: 5_000n,
      companyPaymentAmountCents: 0n,
      paymentPath: "supplier_direct",
      payeePartyId: "party-1",
      payeeNameSnapshot: "北京某某商贸"
    });

    await service.updateDraft("payment-1", "material-1", {
      settlementAmountCents: "5000",
      supplierBalanceAmountCents: "5000",
      companyPaymentAmountCents: "0",
      paymentPath: "supplier_direct",
      expectedPaymentAt: "2026-07-20T00:00:00.000Z",
      paymentNote: "全部使用供应商余额"
    });

    expect(tx.spotProcurementPayment.update).toHaveBeenCalledWith({
      where: { id: "payment-1" },
      data: expect.objectContaining({
        payeePartyId: "party-1",
        payeeNameSnapshot: "北京某某商贸",
        payeeBankAccountSnapshot: null
      })
    });
  });

  it.each([
    {
      name: "供应商直付",
      payment: completePayment(),
      missing: {
        paymentNote: null,
        supportingAttachmentFileId: "file-support"
      },
      message: "请填写真实付款说明"
    },
    {
      name: "经办人垫付报回",
      payment: completePayment({
        paymentPath: "handler_reimbursement",
        merchantPaymentProofFileId: "file-support"
      }),
      missing: {
        paymentNote: "垫付报回",
        supportingAttachmentFileId: null
      },
      message: "请上传付款申请支撑附件"
    },
    {
      name: "全额余额抵扣",
      payment: completePayment({
        settlementAmountCents: 5_000n,
        supplierBalanceAmountCents: 5_000n,
        companyPaymentAmountCents: 0n,
        paymentMethod: null,
        payeeAccountNameSnapshot: null,
        payeeBankNameSnapshot: null,
        payeeBankAccountSnapshot: null,
        expectedPaymentAt: null
      }),
      missing: {
        paymentNote: null,
        supportingAttachmentFileId: "file-support"
      },
      message: "请填写真实付款说明"
    }
  ])("提交$name仍要求真实说明和支撑附件", async ({ payment, missing, message }) => {
    const { service, tx, balance } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([{ ...payment, ...missing }]);
    role(tx, "material_staff");
    balance.suggestionWithClient.mockResolvedValue({
      availableBalanceAmountCents:
        payment.supplierBalanceAmountCents.toString(),
      suggestedBalanceAmountCents:
        payment.supplierBalanceAmountCents.toString()
    });

    await expect(
      service.submit("payment-1", "material-1")
    ).rejects.toThrow(message);
    expect(tx.approvalInstance.create).not.toHaveBeenCalled();
    expect(balance.reserve).not.toHaveBeenCalled();
  });

  it("allows one active handler-uploaded file to serve both support and merchant-proof semantic fields", async () => {
    const { service, tx } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([draftPayment]);
    role(tx, "material_staff");
    tx.spotProcurementPayment.update.mockResolvedValue(
      completePayment({
        paymentPath: "handler_reimbursement",
        merchantPaymentProofFileId: "file-support"
      })
    );

    await service.updateDraft("payment-1", "material-1", {
      ...validDraftInput(),
      paymentPath: "handler_reimbursement",
      merchantPaymentProofFileId: "file-support"
    });

    expect(tx.fileObject.findMany).toHaveBeenCalledWith({
      where: { id: { in: ["file-support"] } },
      select: {
        id: true,
        storageStatus: true,
        uploadedByUserId: true
      }
    });
  });

  it("clears stale payee accounts when the payment path changes and requires fresh bank details", async () => {
    const { service, tx } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([completePayment()]);
    role(tx, "material_staff");

    await expect(
      service.updateDraft("payment-1", "material-1", {
        paymentPath: "handler_reimbursement",
        merchantPaymentProofFileId: "file-support"
      })
    ).rejects.toThrow("银行转账必须填写完整收款账户信息");
    expect(tx.spotProcurementPayment.update).not.toHaveBeenCalled();
  });

  it("clears bank-only snapshots when payment method changes away from bank transfer", async () => {
    const { service, tx } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([completePayment()]);
    role(tx, "material_staff");
    tx.spotProcurementPayment.update.mockResolvedValue(
      completePayment({
        paymentMethod: "cash",
        payeeAccountNameSnapshot: null,
        payeeBankNameSnapshot: null,
        payeeBankAccountSnapshot: null
      })
    );

    await service.updateDraft("payment-1", "material-1", {
      paymentMethod: "cash"
    });

    expect(tx.spotProcurementPayment.update).toHaveBeenCalledWith({
      where: { id: "payment-1" },
      data: expect.objectContaining({
        paymentMethod: "cash",
        payeeAccountNameSnapshot: null,
        payeeBankNameSnapshot: null,
        payeeBankAccountSnapshot: null
      })
    });
  });

  it("rejects a malformed three-part amount composition before writing", async () => {
    const { service, tx } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([draftPayment]);
    role(tx, "material_staff");

    await expect(
      service.updateDraft("payment-1", "material-1", {
        ...validDraftInput(),
        settlementAmountCents: "8000",
        supplierBalanceAmountCents: "3000",
        companyPaymentAmountCents: "4999"
      })
    ).rejects.toEqual(
      new BadRequestException(
        "本次结算金额必须等于供应商余额抵扣金额与公司实际付款金额之和"
      )
    );
    expect(tx.spotProcurementPayment.update).not.toHaveBeenCalled();
  });

  it("submits under Serializable after version then stable payment locks, reserves balance and freezes approval facts", async () => {
    const { service, prisma, tx, balance, audit, approvalForms } = harness();
    const completeDraft = completePayment({
      settlementAmountCents: 8_000n,
      supplierBalanceAmountCents: 3_000n,
      companyPaymentAmountCents: 5_000n
    });
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([completeDraft]);
    role(tx, "material_staff");
    tx.spotProcurementPayment.update.mockResolvedValue({
      ...completeDraft,
      status: "approval_pending",
      submittedAt: new Date()
    });
    balance.reserve.mockResolvedValue({
      reservationId: "reservation-1",
      amountCents: 3_000n
    });
    balance.suggestionWithClient.mockResolvedValue({
      availableBalanceAmountCents: "3000",
      suggestedBalanceAmountCents: "3000"
    });

    mockConfiguredApprovalAssignments(tx);
    const result = await service.submit("payment-1", "material-1");

    expect(result.status).toBe("approval_pending");
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.$queryRaw.mock.invocationCallOrder[1]
    );
    expect(balance.reserve).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        paymentId: "payment-1",
        amountCents: 3_000n
      })
    );
    expect(tx.approvalInstance.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        flowType: "spot_procurement.payment.approve",
        businessType: "spot_procurement_payment",
        businessId: "payment-1",
        applicantUserId: "material-1",
        frozenNodes: [
          {
            name: "项目经理审批",
            mode: "any",
            roleKeys: ["project_manager"],
            approvedRoleKeys: [],
            protocolVersion: 1,
            executionMode: "serial"
          },
          {
            name: "物资部主管审批",
            mode: "any",
            roleKeys: ["material_director"],
            approvedRoleKeys: [],
            protocolVersion: 1,
            executionMode: "serial"
          },
          {
            name: "综合部主管审批",
            mode: "any",
            roleKeys: ["comprehensive_director"],
            approvedRoleKeys: [],
            protocolVersion: 1,
            executionMode: "serial"
          },
          {
            name: "财务主管审批",
            mode: "any",
            roleKeys: ["finance_director"],
            approvedRoleKeys: [],
            protocolVersion: 1,
            executionMode: "serial"
          },
          {
            name: "董事长或总经理审批",
            mode: "any",
            roleKeys: ["chairman", "general_manager"],
            approvedRoleKeys: [],
            protocolVersion: 1,
            executionMode: "serial"
          }
        ]
      })
    });
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "spot_procurement.payment.approval.submit",
        metadata: expect.objectContaining({
          settlementAmountCents: "8000",
          supplierBalanceAmountCents: "3000",
          companyPaymentAmountCents: "5000",
          reservationId: "reservation-1",
          bankAccountProvided: true,
          bankAccountLast4: "0001"
        })
      })
    );
    expect(approvalForms.tryRefreshLatestForBusiness).toHaveBeenCalledWith(
      "spot_procurement_payment",
      "payment-1",
      "material-1",
      "approval.submit"
    );
    expect(prisma.$transaction.mock.invocationCallOrder[0]).toBeLessThan(
      approvalForms.tryRefreshLatestForBusiness.mock.invocationCallOrder[0]
    );
    const submitAudit = audit.record.mock.calls.find(
      ([, input]) =>
        (input as { action?: string }).action ===
        "spot_procurement.payment.approval.submit"
    )?.[1] as { metadata?: Record<string, unknown> };
    expect(submitAudit.metadata).not.toHaveProperty(
      "payeeBankAccountSnapshot"
    );
    expect(prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );
  });

  it.each([
    {
      account: "12",
      companyPaymentAmountCents: 5_000n,
      supplierBalanceAmountCents: 3_000n,
      expectedProvided: true,
      expectedLast4: "12"
    },
    {
      account: null,
      companyPaymentAmountCents: 0n,
      supplierBalanceAmountCents: 8_000n,
      expectedProvided: false,
      expectedLast4: null
    }
  ])("stores only safe bank-account audit facts for short or absent accounts", async ({
    account,
    companyPaymentAmountCents,
    supplierBalanceAmountCents,
    expectedProvided,
    expectedLast4
  }) => {
    const { service, tx, balance, audit } = harness();
    const completeDraft = completePayment({
      settlementAmountCents: 8_000n,
      supplierBalanceAmountCents,
      companyPaymentAmountCents,
      paymentMethod:
        companyPaymentAmountCents === 0n ? null : "bank_transfer",
      payeeAccountNameSnapshot:
        companyPaymentAmountCents === 0n ? null : "北京某某商贸",
      payeeBankNameSnapshot:
        companyPaymentAmountCents === 0n ? null : "中国建设银行",
      payeeBankAccountSnapshot: account,
      expectedPaymentAt:
        companyPaymentAmountCents === 0n
          ? null
          : new Date("2026-07-20T00:00:00.000Z")
    });
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([completeDraft]);
    role(tx, "material_staff");
    balance.suggestionWithClient.mockResolvedValue({
      availableBalanceAmountCents:
        supplierBalanceAmountCents.toString(),
      suggestedBalanceAmountCents:
        supplierBalanceAmountCents.toString()
    });
    balance.reserve.mockResolvedValue({
      reservationId: "reservation-safe-audit",
      amountCents: supplierBalanceAmountCents
    });
    tx.spotProcurementPayment.update.mockResolvedValue({
      ...completeDraft,
      status: "approval_pending"
    });

    mockConfiguredApprovalAssignments(tx);
    await service.submit("payment-1", "material-1");

    const submitAudit = audit.record.mock.calls.find(
      ([, input]) =>
        (input as { action?: string }).action ===
        "spot_procurement.payment.approval.submit"
    )?.[1] as { metadata?: Record<string, unknown> };
    expect(submitAudit.metadata).toEqual(
      expect.objectContaining({
        bankAccountProvided: expectedProvided,
        bankAccountLast4: expectedLast4
      })
    );
    expect(submitAudit.metadata).not.toHaveProperty(
      "payeeBankAccountSnapshot"
    );
  });

  it("rejects a later submit when active payment settlement would exceed the frozen version", async () => {
    const { service, tx, balance } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        completePayment({
          settlementAmountCents: 6_000n,
          companyPaymentAmountCents: 6_000n
        }),
        {
          ...draftPayment,
          id: "payment-2",
          code: "LXCG-001-V1-P002",
          status: "approval_pending",
          settlementAmountCents: 5_000n,
          companyPaymentAmountCents: 5_000n
        }
      ]);
    role(tx, "material_staff");

    await expect(
      service.submit("payment-1", "material-1")
    ).rejects.toEqual(
      new ConflictException("有效付款申请累计结算金额不能超过当前采购批准金额")
    );
    expect(balance.reserve).not.toHaveBeenCalled();
  });

  it("lets only the frozen handler submit or create payment drafts even when another material role is valid", async () => {
    const { service, tx } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([draftPayment]);
    role(tx, "material_director");

    await expect(
      service.submit("payment-1", "material-director-1")
    ).rejects.toEqual(
      new ForbiddenException("只有采购经办人可以确认并提交付款申请")
    );
  });

  it("moves through fixed nodes and final approval stops at approved pending payment", async () => {
    const { service, tx, approvalForms } = harness();
    const approval = {
      id: "approval-1",
      status: "approval_pending",
      currentNodeIndex: 3,
      applicantUserId: "material-1",
      frozenNodes: [
        {
          name: "综合部主管审批",
          mode: "any",
          roleKeys: ["comprehensive_director"],
          approvedRoleKeys: ["comprehensive_director"]
        },
        {
          name: "项目经理审批",
          mode: "any",
          roleKeys: ["project_manager"],
          approvedRoleKeys: ["project_manager"]
        },
        {
          name: "财务主管审批",
          mode: "any",
          roleKeys: ["finance_director"],
          approvedRoleKeys: ["finance_director"]
        },
        {
          name: "董事长或总经理审批",
          mode: "any",
          roleKeys: ["chairman", "general_manager"]
        }
      ]
    };
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        { ...draftPayment, status: "approval_pending", submittedAt: new Date() }
      ])
      .mockResolvedValueOnce([approval]);
    role(tx, "chairman");
    queueActivePaymentApprovalSignature(tx.$queryRaw, "chairman-1");
    tx.spotProcurementPayment.update.mockResolvedValue({
      ...draftPayment,
      status: "approved_pending_payment"
    });

    const result = await service.review("payment-1", "chairman-1", {
      decision: "approve"
    });

    expect(result.status).toBe("approved_pending_payment");
    expect(tx.spotProcurementPayment.update).toHaveBeenCalledWith({
      where: { id: "payment-1" },
      data: expect.objectContaining({
        status: "approved_pending_payment",
        approvedAt: expect.any(Date)
      })
    });
    expect(tx.spotProcurementPayment.update).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ paidAmountCents: expect.anything() })
      })
    );
    expect(approvalForms.tryRefreshLatestForBusiness).toHaveBeenCalledWith(
      "spot_procurement_payment",
      "payment-1",
      "chairman-1",
      "approval.approve"
    );
  });

  it("rejects a terminal reject decision for the real A5 form without writing business facts", async () => {
    const current = realPaymentReviewHarness();

    await expect(
      current.service.review("payment-1", "project-manager-1", {
        decision: "reject",
        comment: "不同意"
      })
    ).rejects.toEqual(
      new BadRequestException(
        "项目零星付款只允许通过或退回申请人修改"
      )
    );
    expectNoPaymentReviewWrites(current);
  });

  it.each(["0", "999"])(
    "rejects legacy supplier-balance field %s on the real A5 form without writing approval metadata",
    async (adjustedSupplierBalanceAmountCents) => {
      const current = realPaymentReviewHarness();

      await expect(
        current.service.review(
          "payment-1",
          "project-manager-1",
          {
            decision: "approve",
            adjustedSupplierBalanceAmountCents
          }
        )
      ).rejects.toEqual(
        new BadRequestException(
          "项目零星付款不支持调整供应商余额抵扣金额"
        )
      );
      expectNoPaymentReviewWrites(current);
    }
  );

  it("freezes a default approval comment for the real A5 form", async () => {
    const { service, tx } = realPaymentReviewHarness();
    queueActivePaymentApprovalSignature(
      tx.$queryRaw,
      "project-manager-1"
    );

    await service.review("payment-1", "project-manager-1", {
      decision: "approve"
    });

    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "approve",
        actorUserId: "project-manager-1",
        comment: "同意",
        approvedRoleKey: "project_manager",
        representedUserId: "project-manager-1",
        signatureFileIdSnapshot: "payment-signature-file-1",
        signatureSha256Snapshot: "a".repeat(64),
        signatureVersionIdSnapshot: "payment-signature-version-1"
      })
    });
  });

  it("fails a real A5 approval before every write when the reviewer has no canvas signature", async () => {
    const current = realPaymentReviewHarness();
    current.tx.$queryRaw
      .mockResolvedValueOnce([
        {
name: "签批人甲", id: "project-manager-1", isActive: true }
      ])
      .mockResolvedValueOnce([]);

    await expect(
      current.service.review("payment-1", "project-manager-1", {
        decision: "approve"
      })
    ).rejects.toThrow(
      "审批手写签名未配置，请先在个人设置中完成手写签名后重试"
    );

    expectNoPaymentReviewWrites(current);
    expect(
      current.approvalForms.tryRefreshLatestForBusiness
    ).not.toHaveBeenCalled();
  });

  it("fails a real A5 approval before every write when the signature file digest has drifted", async () => {
    const current = realPaymentReviewHarness();
    current.tx.$queryRaw
      .mockResolvedValueOnce([
        {
name: "签批人甲", id: "project-manager-1", isActive: true }
      ])
      .mockResolvedValueOnce([
        {
          id: "payment-signature-version-1",
          fileId: "payment-signature-file-1",
          contentSha256: "a".repeat(64)
        }
      ])
      .mockResolvedValueOnce([
        {
          id: "payment-signature-file-1",
          contentSha256: "b".repeat(64),
          storageStatus: "active"
        }
      ]);

    await expect(
      current.service.review("payment-1", "project-manager-1", {
        decision: "approve"
      })
    ).rejects.toThrow(
      "审批手写签名版本校验失败，请重新签名后重试"
    );

    expectNoPaymentReviewWrites(current);
    expect(
      current.approvalForms.tryRefreshLatestForBusiness
    ).not.toHaveBeenCalled();
  });

  it("rejects a damaged approval-node snapshot before reading the reviewer signature or writing", async () => {
    const current = harness();
    current.tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        {
          ...draftPayment,
          status: "approval_pending",
          submittedAt: new Date()
        }
      ])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 0,
          applicantUserId: "material-1",
          frozenNodes: [
            {
              name: "项目经理审批",
              mode: "any",
              roleKeys: ["project_manager"]
            },
            null
          ]
        }
      ]);
    roles(current.tx, { project: ["project_manager"] });
    queueActivePaymentApprovalSignature(
      current.tx.$queryRaw,
      "project-manager-1"
    );

    await expect(
      current.service.review("payment-1", "project-manager-1", {
        decision: "approve"
      })
    ).rejects.toThrow("付款审批节点快照损坏");

    expect(current.tx.$queryRaw).toHaveBeenCalledTimes(3);
    expectNoPaymentReviewWrites(current);
  });

  it("requires a reason before returning the real A5 form to its applicant", async () => {
    const current = realPaymentReviewHarness();

    await expect(
      current.service.review("payment-1", "project-manager-1", {
        decision: "return_to_applicant",
        comment: "   "
      })
    ).rejects.toEqual(
      new BadRequestException("退回付款申请时必须填写原因")
    );
    expectNoPaymentReviewWrites(current);
  });

  it("returns the real A5 form into a new draft that restarts from comprehensive review", async () => {
    const { service, prisma, tx, audit, submitted } =
      realPaymentReviewHarness();
    const sourceLines = [
      {
        id: "payment-line-old",
        paymentId: "payment-1",
        procurementVersionId: "version-1",
        procurementLineId: "procurement-line-1",
        sortOrder: 1,
        approvedQuantitySnapshot: new Prisma.Decimal("10"),
        paymentQuantity: new Prisma.Decimal("10"),
        unitPrice: new Prisma.Decimal("10.00"),
        amountCents: 10_000n,
        expectedInvoiceCondition: "vat_general",
        vatRateOptionId: "vat-13",
        vatRateValueSnapshot: new Prisma.Decimal("0.13"),
        vatRateLabelSnapshot: "13%"
      }
    ];
    const sourceChannels = [
      {
        id: "channel-old-primary",
        paymentId: "payment-1",
        sortOrder: 1,
        channelType: "bank_transfer",
        accountNameSnapshot: "北京某某供应链",
        accountNumberSnapshot: "6222000012345678",
        bankNameSnapshot: "中国建设银行",
        channelNote: "对公账户",
        isPrimary: true
      }
    ];
    const sourceMethods = [
      {
        id: "method-old",
        paymentId: "payment-1",
        paymentMethod: "bank_transfer",
        sortOrder: 1
      }
    ];
    const sourceAttachments = [
      {
        id: "attachment-old",
        paymentId: "payment-1",
        fileId: "file-old-evidence",
        category: "merchant_quote",
        uploadedByUserId: "material-1"
      }
    ];
    const clonedLines = sourceLines.map((line) => ({
      ...line,
      id: "payment-line-new",
      paymentId: "payment-2"
    }));
    const clonedChannels = sourceChannels.map((channel) => ({
      ...channel,
      id: "channel-new-primary",
      paymentId: "payment-2"
    }));
    const clonedMethods = sourceMethods.map((method) => ({
      ...method,
      id: "method-new",
      paymentId: "payment-2"
    }));
    tx.spotProcurementPaymentLine.findMany
      .mockResolvedValueOnce(sourceLines)
      .mockResolvedValueOnce(clonedLines);
    tx.spotProcurementPaymentChannel.findMany
      .mockResolvedValueOnce(sourceChannels)
      .mockResolvedValueOnce(clonedChannels);
    tx.spotProcurementPaymentMethodOption.findMany
      .mockResolvedValueOnce(sourceMethods)
      .mockResolvedValueOnce(clonedMethods);
    tx.spotProcurementPaymentAttachment.findMany.mockResolvedValue(
      sourceAttachments
    );
    tx.spotProcurementPayment.create.mockImplementation(({ data }) =>
      Promise.resolve({ id: "payment-2", ...data })
    );
    tx.spotProcurementPaymentChannel.create.mockImplementation(
      ({ data }) =>
        Promise.resolve({ id: "channel-new-primary", ...data })
    );
    tx.spotProcurementPayment.update.mockImplementation(
      ({ where, data }) =>
        Promise.resolve({ ...submitted, id: where.id, ...data })
    );

    const result = await service.review(
      "payment-1",
      "project-manager-1",
      {
        decision: "return_to_applicant",
        comment: "  请补充付款依据  "
      }
    );

    expect(result).toEqual(
      expect.objectContaining({
        status: "returned",
        newDraftPaymentId: "payment-2"
      })
    );
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "return_to_applicant",
        comment: "请补充付款依据",
        approvedRoleKey: "project_manager",
        representedUserId: "project-manager-1"
      })
    });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.not.objectContaining({
        signatureFileIdSnapshot: expect.anything(),
        signatureSha256Snapshot: expect.anything(),
        signatureVersionIdSnapshot: expect.anything()
      })
    });
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-1" },
      data: { status: "returned_to_applicant" }
    });
    expect(tx.spotProcurementPayment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        projectId: "project-1",
        procurementId: "procurement-1",
        procurementVersionId: "version-1",
        code: "LXCG-001-V1-P002",
        status: "draft",
        settlementAmountCents: 10_000n,
        supplierBalanceAmountCents: 0n,
        companyPaymentAmountCents: 10_000n,
        paidAmountCents: 0n,
        executedSupplierBalanceAmountCents: 0n,
        canceledAmountCents: 0n,
        canceledCompanyPaymentAmountCents: 0n,
        canceledSupplierBalanceAmountCents: 0n,
        paymentPath: "supplier_direct",
        paymentMethod: "bank_transfer",
        paymentType: "company_direct",
        merchantNameSnapshot: "北京某某商贸",
        merchantPayeeMismatchNote: "商户委托关联公司收款",
        payeePartyId: null,
        payeeUserId: null,
        payeeNameSnapshot: "北京某某供应链",
        payeeAccountNameSnapshot: "北京某某供应链",
        payeeBankNameSnapshot: "中国建设银行",
        payeeBankAccountSnapshot: "6222000012345678",
        expectedPaymentAt: null,
        paymentNote: null,
        supportingAttachmentFileId: null,
        merchantPaymentProofFileId: null,
        balanceOverrideReason: null,
        payerCompanyEntityId: "company-1",
        payerCompanyNameSnapshot: "云南建工集团",
        payerUnifiedSocialCreditCodeSnapshot: "91530000TEST000001",
        approvalAmountCents: 10_000n,
        primaryPaymentChannelId: null,
        handlerUserId: "material-1",
        createdByUserId: "project-manager-1",
        actualPurchaseBatchId: null,
        draftOrigin: null,
        payerAccountKind: null,
        originalDebtorCompanyId: null
      })
    });
    expect(tx.spotProcurementPaymentLine.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          paymentId: "payment-2",
          procurementLineId: "procurement-line-1",
          paymentQuantity: new Prisma.Decimal("10"),
          amountCents: 10_000n
        })
      ]
    });
    expect(tx.spotProcurementPaymentChannel.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        paymentId: "payment-2",
        channelType: "bank_transfer",
        isPrimary: true
      })
    });
    expect(
      tx.spotProcurementPaymentMethodOption.createMany
    ).toHaveBeenCalledWith({
      data: [
        {
          paymentId: "payment-2",
          paymentMethod: "bank_transfer",
          sortOrder: 1
        }
      ]
    });
    expect(tx.spotProcurementPayment.update).toHaveBeenCalledWith({
      where: { id: "payment-2" },
      data: {
        primaryPaymentChannelId: "channel-new-primary",
        paymentMethod: "bank_transfer",
        payeeAccountNameSnapshot: "北京某某供应链",
        payeeBankNameSnapshot: "中国建设银行",
        payeeBankAccountSnapshot: "6222000012345678"
      }
    });
    expect(
      tx.spotProcurementPaymentAttachment.findMany
    ).toHaveBeenCalledWith({
      where: { paymentId: "payment-1" },
      orderBy: { createdAt: "asc" }
    });
    expect(
      tx.spotProcurementPaymentAttachment.createMany
    ).not.toHaveBeenCalled();
    expect(
      tx.spotProcurementPaymentAttachment.deleteMany
    ).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "spot_procurement.payment.approval.return_to_applicant",
        metadata: expect.objectContaining({
          oldPaymentId: "payment-1",
          newDraftPaymentId: "payment-2",
          retainedOriginalAttachmentCount: 1,
          clonedPaymentLineCount: 1,
          clonedPaymentChannelCount: 1,
          clonedPaymentMethodCount: 1
        })
      })
    );
    expect(tx.approvalInstance.create).not.toHaveBeenCalled();

    const newDraft = await tx.spotProcurementPayment.create.mock.results[0]
      ?.value;
    prisma.spotProcurementPayment.findUnique.mockResolvedValue(newDraft);
    tx.spotProcurementPayment.findUnique.mockResolvedValue(newDraft);
    tx.spotProcurementVersion.findUnique.mockResolvedValue({
      id: "version-1",
      status: "approved",
      versionNo: 1
    });
    tx.$queryRaw.mockResolvedValueOnce([version]);
    tx.spotProcurementPaymentLine.findMany.mockResolvedValueOnce(clonedLines);
    tx.spotProcurementLine.findMany.mockResolvedValueOnce([
      {
        id: "procurement-line-1",
        quantity: new Prisma.Decimal("10")
      }
    ]);
    tx.spotProcurementPaymentChannel.findMany.mockResolvedValueOnce(
      clonedChannels
    );
    tx.spotProcurementPaymentMethodOption.findMany.mockResolvedValueOnce(
      clonedMethods
    );
    tx.spotProcurementPayment.findMany.mockResolvedValueOnce([]);

    mockConfiguredApprovalAssignments(tx);
    await service.submit("payment-2", "material-1");

    expect(tx.approvalInstance.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: "payment-2",
        currentNodeIndex: 0,
        frozenNodes: expect.arrayContaining([
          expect.objectContaining({
            name: "物资部主管审批",
            roleKeys: ["material_director"]
          })
        ])
      })
    });
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "spot_procurement.payment.approval.submit",
        businessId: "payment-2",
        metadata: expect.objectContaining({
          payerCompanyEntityId: "company-1"
        })
      })
    );
  });

  it("uses canonical global/project role resolution at the current project-manager node", async () => {
    const invalidGlobal = harness();
    invalidGlobal.tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        {
          ...draftPayment,
          status: "approval_pending",
          submittedAt: new Date()
        }
      ])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 0,
          applicantUserId: "material-1",
          frozenNodes: [
            {
              name: "项目经理审批",
              mode: "any",
              roleKeys: ["project_manager"]
            }
          ]
        }
      ]);
    roles(invalidGlobal.tx, {
      global: ["finance_director", "project_manager"]
    });

    await expect(
      invalidGlobal.service.review(
        "payment-1",
        "finance-director-1",
        { decision: "approve" }
      )
    ).rejects.toThrow("当前用户不是本付款审批节点处理人");
    expect(
      invalidGlobal.tx.approvalActionLog.create
    ).not.toHaveBeenCalled();

    const validProject = harness();
    validProject.tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        {
          ...draftPayment,
          status: "approval_pending",
          submittedAt: new Date()
        }
      ])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 0,
          applicantUserId: "material-1",
          frozenNodes: [
            {
              name: "项目经理审批",
              mode: "any",
              roleKeys: ["project_manager"]
            },
            {
              name: "财务主管审批",
              mode: "any",
              roleKeys: ["finance_director"]
            }
          ]
        }
      ]);
    roles(validProject.tx, { project: ["project_manager"] });
    queueActivePaymentApprovalSignature(
      validProject.tx.$queryRaw,
      "project-manager-1"
    );

    await expect(
      validProject.service.review(
        "payment-1",
        "project-manager-1",
        { decision: "approve" }
      )
    ).resolves.toEqual(
      expect.objectContaining({ status: "approval_pending" })
    );
    expect(validProject.approvalForms.tryRefreshLatestForBusiness).toHaveBeenCalledWith(
      "spot_procurement_payment",
      "payment-1",
      "project-manager-1",
      "approval.approve"
    );

    const validGlobal = harness();
    validGlobal.tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        {
          ...draftPayment,
          status: "approval_pending",
          submittedAt: new Date()
        }
      ])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 0,
          applicantUserId: "material-1",
          frozenNodes: [
            {
              name: "财务主管审批",
              mode: "any",
              roleKeys: ["finance_director"]
            },
            {
              name: "董事长或总经理审批",
              mode: "any",
              roleKeys: ["chairman", "general_manager"]
            }
          ]
        }
      ]);
    roles(validGlobal.tx, { global: ["finance_director"] });
    queueActivePaymentApprovalSignature(
      validGlobal.tx.$queryRaw,
      "finance-director-1"
    );

    await expect(
      validGlobal.service.review(
        "payment-1",
        "finance-director-1",
        { decision: "approve" }
      )
    ).resolves.toEqual(
      expect.objectContaining({ status: "approval_pending" })
    );
  });

  it.each([
    "approve",
    "reject",
    "return_to_applicant"
  ] as const)(
    "requires explicit self-review confirmation for applicant %s",
    async (decision) => {
      const current = harness();
      current.tx.$queryRaw
        .mockResolvedValueOnce([version])
        .mockResolvedValueOnce([
          {
            ...draftPayment,
            status: "approval_pending",
            submittedAt: new Date()
          }
        ])
        .mockResolvedValueOnce([
          {
            id: "approval-1",
            status: "approval_pending",
            currentNodeIndex: 0,
            applicantUserId: "material-1",
            frozenNodes: [
              {
                name: "综合部主管审批",
                mode: "any",
                roleKeys: ["comprehensive_director"]
              }
            ]
          }
        ]);
      role(current.tx, "comprehensive_director");

      await expect(
        current.service.review("payment-1", "material-1", {
          decision,
          comment:
            decision === "approve" ? undefined : "申请人不能处理自己的单据"
        })
      ).rejects.toThrow("自审原因");
      expectNoPaymentReviewWrites(current);
    }
  );

  it("requires reason and current-password confirmation for chairman or GM approving their own payment", async () => {
    const makeHarness = () => {
      const current = harness();
      current.tx.$queryRaw
        .mockResolvedValueOnce([version])
        .mockResolvedValueOnce([
          {
            ...draftPayment,
            status: "approval_pending",
            submittedAt: new Date()
          }
        ])
        .mockResolvedValueOnce([
          {
            id: "approval-1",
            status: "approval_pending",
            currentNodeIndex: 0,
            applicantUserId: "leader-1",
            frozenNodes: [
              {
                name: "董事长或总经理审批",
                mode: "any",
                roleKeys: ["chairman", "general_manager"]
              }
            ]
          }
        ]);
      roles(current.tx, { global: ["chairman"] });
      current.tx.spotProcurementPayment.update.mockResolvedValue({
        ...draftPayment,
        status: "approved_pending_payment"
      });
      return current;
    };

    const missingReason = makeHarness();
    await expect(
      missingReason.service.review(
        "payment-1",
        "leader-1",
        {
          decision: "approve",
          confirmationPassword: "Current@123"
        } as ReviewSpotProcurementPaymentDto
      )
    ).rejects.toThrow(
      "董事长或总经理审批自己发起的业务时，请填写自审原因"
    );
    expect(
      missingReason.tx.approvalActionLog.create
    ).not.toHaveBeenCalled();

    const missingPassword = makeHarness();
    await expect(
      missingPassword.service.review(
        "payment-1",
        "leader-1",
        {
          decision: "approve",
          selfReviewReason: "项目紧急"
        } as ReviewSpotProcurementPaymentDto
      )
    ).rejects.toThrow(
      "董事长或总经理自审前，请输入当前密码完成二次确认"
    );
    expect(
      missingPassword.tx.approvalActionLog.create
    ).not.toHaveBeenCalled();

    const wrongPassword = makeHarness();
    wrongPassword.auth.confirmPassword.mockRejectedValue(
      new ForbiddenException("当前密码不正确")
    );
    await expect(
      wrongPassword.service.review(
        "payment-1",
        "leader-1",
        {
          decision: "approve",
          selfReviewReason: "项目紧急",
          confirmationPassword: "wrong-password"
        } as ReviewSpotProcurementPaymentDto
      )
    ).rejects.toThrow("当前密码不正确");
    expect(
      wrongPassword.tx.approvalActionLog.create
    ).not.toHaveBeenCalled();
    expect(
      wrongPassword.tx.spotProcurementPayment.update
    ).not.toHaveBeenCalled();
  });

  it("records only trimmed self-review reason after successful password confirmation", async () => {
    const { service, tx, audit, auth } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        {
          ...draftPayment,
          status: "approval_pending",
          submittedAt: new Date()
        }
      ])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 0,
          applicantUserId: "leader-1",
          frozenNodes: [
            {
              name: "董事长或总经理审批",
              mode: "any",
              roleKeys: ["chairman", "general_manager"]
            }
          ]
        }
      ]);
    roles(tx, { global: ["chairman"] });
    queueActivePaymentApprovalSignature(tx.$queryRaw, "leader-1");
    tx.spotProcurementPayment.update.mockResolvedValue({
      ...draftPayment,
      status: "approved_pending_payment"
    });

    await service.review(
      "payment-1",
      "leader-1",
      {
        decision: "approve",
        selfReviewReason: "  项目紧急且由本人发起  ",
        confirmationPassword: "Current@123"
      } as ReviewSpotProcurementPaymentDto
    );

    expect(auth.confirmPassword).toHaveBeenCalledWith(
      "leader-1",
      "Current@123"
    );
    const actionData =
      tx.approvalActionLog.create.mock.calls[0]?.[0].data;
    expect(actionData.metadata).toEqual(
      expect.objectContaining({
        reviewRoleKey: "chairman",
        selfReview: true,
        selfReviewReason: "项目紧急且由本人发起"
      })
    );
    const reviewAudit = audit.record.mock.calls.find(
      ([, input]) =>
        (input as { action?: string }).action ===
        "spot_procurement.payment.approval.approve"
    )?.[1];
    expect(reviewAudit).toEqual(
      expect.objectContaining({
        metadata: expect.objectContaining({
          selfReview: true,
          selfReviewReason: "项目紧急且由本人发起"
        })
      })
    );
    expect(JSON.stringify(actionData)).not.toContain("Current@123");
    expect(JSON.stringify(reviewAudit)).not.toContain("Current@123");
  });

  it.each(["reject", "return_to_applicant"] as const)(
    "requires full chairman self-review confirmation before %s and writes nothing on failure",
    async (decision) => {
      const comment = "本人复核后不同意";

      const missingReason = chairmanSelfReviewHarness();
      await expect(
        missingReason.service.review("payment-1", "leader-1", {
          decision,
          comment,
          confirmationPassword: "Current@123"
        } as ReviewSpotProcurementPaymentDto)
      ).rejects.toThrow(
        "董事长或总经理审批自己发起的业务时，请填写自审原因"
      );
      expectNoPaymentReviewWrites(missingReason);

      const missingPassword = chairmanSelfReviewHarness();
      await expect(
        missingPassword.service.review("payment-1", "leader-1", {
          decision,
          comment,
          selfReviewReason: "  本人复核确认  "
        } as ReviewSpotProcurementPaymentDto)
      ).rejects.toThrow(
        "董事长或总经理自审前，请输入当前密码完成二次确认"
      );
      expectNoPaymentReviewWrites(missingPassword);

      const wrongPassword = chairmanSelfReviewHarness();
      wrongPassword.auth.confirmPassword.mockRejectedValue(
        new ForbiddenException("当前密码不正确")
      );
      const caught = await wrongPassword.service
        .review("payment-1", "leader-1", {
          decision,
          comment,
          selfReviewReason: "  本人复核确认  ",
          confirmationPassword: "wrong-password"
        } as ReviewSpotProcurementPaymentDto)
        .catch((error: unknown) => error);
      expect(caught).toBeInstanceOf(ForbiddenException);
      expect((caught as Error).message).toBe("当前密码不正确");
      expect(
        JSON.stringify({
          message: (caught as Error).message,
          response: (caught as ForbiddenException).getResponse()
        })
      ).not.toContain("wrong-password");
      expectNoPaymentReviewWrites(wrongPassword);
    }
  );

  it.each([
    ["reject", "rejected"],
    ["return_to_applicant", "returned"]
  ] as const)(
    "records trimmed chairman self-review metadata for %s without persisting the password",
    async (decision, expectedStatus) => {
      const { service, tx, balance, audit, auth } =
        chairmanSelfReviewHarness();
      tx.spotProcurementPayment.update.mockResolvedValue({
        ...draftPayment,
        status: expectedStatus
      });
      tx.spotProcurementPayment.create.mockResolvedValue({
        ...draftPayment,
        id: "payment-2",
        code: "LXCG-001-V1-P002",
        status: "draft"
      });

      const result = await service.review("payment-1", "leader-1", {
        decision,
        comment: "本人复核后不同意",
        selfReviewReason: "  本人复核确认  ",
        confirmationPassword: "Current@123"
      } as ReviewSpotProcurementPaymentDto);

      expect(auth.confirmPassword).toHaveBeenCalledWith(
        "leader-1",
        "Current@123"
      );
      expect(balance.releaseReservation).toHaveBeenCalled();
      const actionData =
        tx.approvalActionLog.create.mock.calls[0]?.[0].data;
      expect(actionData.metadata).toEqual(
        expect.objectContaining({
          reviewRoleKey: "chairman",
          selfReview: true,
          selfReviewReason: "本人复核确认"
        })
      );
      const reviewAudit = audit.record.mock.calls.find(
        ([, input]) =>
          (input as { action?: string }).action ===
          `spot_procurement.payment.approval.${decision}`
      )?.[1];
      expect(reviewAudit).toEqual(
        expect.objectContaining({
          metadata: expect.objectContaining({
            selfReview: true,
            selfReviewReason: "本人复核确认"
          })
        })
      );
      expect(JSON.stringify(actionData)).not.toContain("Current@123");
      expect(JSON.stringify(reviewAudit)).not.toContain("Current@123");
      expect(JSON.stringify(result)).not.toContain("Current@123");
    }
  );

  it.each([
    ["return_to_applicant", "returned"],
    ["reject", "rejected"]
  ] as const)(
    "%s releases the reservation and preserves the submitted payment as a terminal frozen fact",
    async (decision, expectedStatus) => {
      const { service, tx, balance, approvalForms } = harness();
      tx.$queryRaw
        .mockResolvedValueOnce([version])
        .mockResolvedValueOnce([
          {
            ...draftPayment,
            status: "approval_pending",
            submittedAt: new Date()
          }
        ])
        .mockResolvedValueOnce([
          {
            id: "approval-1",
            status: "approval_pending",
            currentNodeIndex: 0,
            applicantUserId: "material-1",
            frozenNodes: [
              {
                name: "综合部主管审批",
                mode: "any",
                roleKeys: ["comprehensive_director"]
              }
            ]
          }
        ]);
      role(tx, "comprehensive_director");
      tx.spotProcurementPayment.update.mockResolvedValue({
        ...draftPayment,
        status: expectedStatus
      });
      tx.spotProcurementPayment.create.mockResolvedValue({
        ...draftPayment,
        id: "payment-2",
        code: "LXCG-001-V1-P002"
      });

      await service.review("payment-1", "comprehensive-1", {
        decision,
        comment: "请重新确认"
      });

      expect(balance.releaseReservation).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          paymentId: "payment-1",
          expectedAmountCents: 0n,
          expectedProjectId: "project-1",
          expectedSupplierKey: "party:party-1",
          actorUserId: "comprehensive-1",
          reason: expect.any(String)
        })
      );
      expect(tx.spotProcurementPayment.update).toHaveBeenCalledWith({
        where: { id: "payment-1" },
        data: expect.objectContaining({ status: expectedStatus })
      });
      if (decision === "return_to_applicant") {
        expect(tx.spotProcurementPayment.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            status: "draft",
            procurementId: "procurement-1",
            procurementVersionId: "version-1",
            handlerUserId: "material-1",
            draftOrigin: "approval_return_clone",
            sourcePaymentId: "payment-1"
          })
        });
      } else {
        expect(tx.spotProcurementPayment.create).not.toHaveBeenCalled();
      }
      expect(approvalForms.tryRefreshLatestForBusiness).toHaveBeenCalledWith(
        "spot_procurement_payment",
        "payment-1",
        "comprehensive-1",
        `approval.${decision}`
      );
    }
  );

  it.each(["reject", "return_to_applicant"] as const)(
    "aborts %s before writing any approval or payment terminal fact when balance release fails",
    async (decision) => {
      const { service, tx, balance, audit } = harness();
      tx.$queryRaw
        .mockResolvedValueOnce([version])
        .mockResolvedValueOnce([
          {
            ...draftPayment,
            status: "approval_pending",
            supplierBalanceAmountCents: 3_000n,
            companyPaymentAmountCents: 7_000n,
            submittedAt: new Date()
          }
        ])
        .mockResolvedValueOnce([
          {
            id: "approval-1",
            status: "approval_pending",
            currentNodeIndex: 0,
            applicantUserId: "material-1",
            frozenNodes: [
              {
                name: "综合部主管审批",
                mode: "any",
                roleKeys: ["comprehensive_director"]
              }
            ]
          }
        ]);
      role(tx, "comprehensive_director");
      balance.releaseReservation.mockRejectedValue(
        new ConflictException(
          "供应商余额预留状态异常，请联系财务处理"
        )
      );

      await expect(
        service.review("payment-1", "comprehensive-1", {
          decision,
          comment: "冻结事实异常，停止终止付款"
        })
      ).rejects.toThrow("供应商余额预留状态异常，请联系财务处理");

      expect(balance.releaseReservation).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          paymentId: "payment-1",
          expectedAmountCents: 3_000n,
          expectedProjectId: "project-1",
          expectedSupplierKey: "party:party-1",
          actorUserId: "comprehensive-1",
          reason: expect.any(String)
        })
      );
      expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
      expect(tx.approvalInstance.update).not.toHaveBeenCalled();
      expect(tx.spotProcurementPayment.update).not.toHaveBeenCalled();
      expect(tx.spotProcurementPayment.create).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    }
  );

  it("retains a signed original duty when a migrated finance duty approves before the earlier project manager duty", async () => {
    const { service, tx } = harness();
    const legacyNodes = [
      { name: "物资部主管审批", mode: "any" as const, roleKeys: ["material_director" as const] },
      { name: "项目经理审批", mode: "any" as const, roleKeys: ["project_manager" as const] },
      { name: "财务主管审批", mode: "any" as const, roleKeys: ["finance_director" as const] },
      { name: "董事长或总经理审批", mode: "any" as const, roleKeys: ["chairman" as const, "general_manager" as const] }
    ];
    const frozenNodes = legacyNodes.map((node, index) => ({
      ...node,
      ...(index === 0 ? { approvedRoleKeys: ["material_director"] } : {}),
      protocolVersion: 1,
      executionMode: "parallel",
      legacySerialCutover: true
    }));
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([{ ...draftPayment, status: "approval_pending" }])
      .mockResolvedValueOnce([{
        id: "approval-1",
        status: "approval_pending",
        currentNodeIndex: 1,
        applicantUserId: "material-1",
        frozenNodes
      }]);
    role(tx, "finance_director");
    queueActivePaymentApprovalSignature(tx.$queryRaw, "finance-1");

    await service.review("payment-1", "finance-1", { decision: "approve" });

    expect(tx.approvalActionLog.create).toHaveBeenCalledTimes(1);
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "approve",
        approvedRoleKey: "finance_director",
        signatureVersionIdSnapshot: "payment-signature-version-1"
      })
    });
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-1" },
      data: expect.objectContaining({
        status: "approval_pending",
        currentNodeIndex: 1,
        frozenNodes: frozenNodes.map((node, index) =>
          index === 2 ? { ...node, approvedRoleKeys: ["finance_director"] } : node
        )
      })
    });
    expect(tx.spotProcurementPayment.update).not.toHaveBeenCalled();
  });

  it.each([false, true])("lets the finance director return a payment and release its legacy reservation (cutover=%s)", async (legacySerialCutover) => {
    const { service, tx, balance, audit } = harness();
    const submitted = {
      ...draftPayment,
      status: "approval_pending",
      settlementAmountCents: 8_000n,
      supplierBalanceAmountCents: 3_000n,
      companyPaymentAmountCents: 5_000n,
      paymentPath: "supplier_direct",
      submittedAt: new Date("2026-07-17T02:00:00.000Z")
    };
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([submitted])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: legacySerialCutover ? 1 : 2,
          applicantUserId: "material-1",
          frozenNodes: [
            {
              name: legacySerialCutover ? "物资部主管审批" : "综合部主管审批",
              mode: "any",
              roleKeys: [legacySerialCutover ? "material_director" : "comprehensive_director"],
              approvedRoleKeys: [legacySerialCutover ? "material_director" : "comprehensive_director"]
            },
            {
              name: "项目经理审批",
              mode: "any",
              roleKeys: ["project_manager"],
              ...(legacySerialCutover ? {} : { approvedRoleKeys: ["project_manager"] })
            },
            {
              name: "财务主管审批",
              mode: "any",
              roleKeys: ["finance_director"]
            },
            {
              name: "董事长或总经理审批",
              mode: "any",
              roleKeys: ["chairman", "general_manager"]
            }
          ].map((node) => legacySerialCutover
            ? { ...node, protocolVersion: 1, executionMode: "parallel", legacySerialCutover: true }
            : node)
        }
      ]);
    role(tx, "finance_director");
    balance.releaseReservation.mockResolvedValue({
      released: true,
      amountCents: 3_000n
    });
    balance.suggestionWithClient.mockResolvedValue({
      availableBalanceAmountCents: "5000",
      suggestedBalanceAmountCents: "5000"
    });
    tx.spotProcurementPayment.update.mockResolvedValue({
      ...submitted,
      status: "returned"
    });
    tx.spotProcurementPayment.create.mockResolvedValue({
      ...submitted,
      id: "payment-2",
      code: "LXCG-001-V1-P002",
      status: "draft",
      supplierBalanceAmountCents: 1_000n,
      companyPaymentAmountCents: 7_000n,
      balanceOverrideReason: "项目现金安排需要保留供应商余额",
      submittedAt: null,
      approvedAt: null
    });

    const result = await service.review("payment-1", "finance-1", {
      decision: "return_to_applicant",
      comment: "项目现金安排需要保留供应商余额",
      adjustedSupplierBalanceAmountCents: "1000"
    });

    expect(result).toEqual(
      expect.objectContaining({
        status: "returned",
        newDraftPaymentId: "payment-2"
      })
    );
    expect(balance.releaseReservation).toHaveBeenCalledWith(
      tx,
      {
        paymentId: "payment-1",
        expectedAmountCents: 3_000n,
        expectedProjectId: "project-1",
        expectedSupplierKey: "party:party-1",
        actorUserId: "finance-1",
        reason:
          "付款申请退回经办人：项目现金安排需要保留供应商余额"
      }
    );
    expect(tx.spotProcurementPayment.update).toHaveBeenCalledWith({
      where: { id: "payment-1" },
      data: { status: "returned" }
    });
    expect(tx.spotProcurementPayment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        code: "LXCG-001-V1-P002",
        status: "draft",
        handlerUserId: "material-1",
        settlementAmountCents: 8_000n,
        supplierBalanceAmountCents: 1_000n,
        companyPaymentAmountCents: 7_000n,
        balanceOverrideReason: "项目现金安排需要保留供应商余额",
        draftOrigin: "approval_return_clone",
        sourcePaymentId: "payment-1"
      })
    });
    expect(tx.spotProcurementPayment.update).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ submittedAt: null })
      })
    );
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "spot_procurement.payment.approval.return_to_applicant",
        metadata: expect.objectContaining({
          oldPaymentId: "payment-1",
          newDraftPaymentId: "payment-2",
          originalSupplierBalanceAmountCents: "3000",
          adjustedSupplierBalanceAmountCents: "1000",
          suggestedBalanceAmountCents: "5000",
          balanceOverrideReason: "项目现金安排需要保留供应商余额",
          reservationReleased: true,
          releasedReservationAmountCents: "3000"
        })
      })
    );
  });

  it("rejects adjusted balance fields outside a finance-director return action", async () => {
    const { service, tx, balance } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        { ...draftPayment, status: "approval_pending", submittedAt: new Date() }
      ])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 0,
          applicantUserId: "material-1",
          frozenNodes: [
            {
              name: "综合部主管审批",
              mode: "any",
              roleKeys: ["comprehensive_director"]
            }
          ]
        }
      ]);
    role(tx, "comprehensive_director");

    await expect(
      service.review("payment-1", "comprehensive-1", {
        decision: "return_to_applicant",
        comment: "尝试修改抵扣",
        adjustedSupplierBalanceAmountCents: "0"
      })
    ).rejects.toEqual(
      new BadRequestException(
        "只有财务主管在退回申请人时可以指定调整后的供应商余额抵扣金额"
      )
    );
    expect(balance.releaseReservation).not.toHaveBeenCalled();
  });

  it.each(["approve", "reject"] as const)(
    "rejects finance %s with an adjusted balance field",
    async (decision) => {
      const { service, tx, balance } = harness();
      tx.$queryRaw
        .mockResolvedValueOnce([version])
        .mockResolvedValueOnce([
          {
            ...draftPayment,
            status: "approval_pending",
            submittedAt: new Date()
          }
        ])
        .mockResolvedValueOnce([
          {
            id: "approval-1",
            status: "approval_pending",
            currentNodeIndex: 0,
            applicantUserId: "material-1",
            frozenNodes: [
              {
                name: "财务主管审批",
                mode: "any",
                roleKeys: ["finance_director"]
              }
            ]
          }
        ]);
      role(tx, "finance_director");

      await expect(
        service.review("payment-1", "finance-1", {
          decision,
          comment: decision === "reject" ? "不同意" : undefined,
          adjustedSupplierBalanceAmountCents: "0"
        })
      ).rejects.toEqual(
        new BadRequestException(
          "财务调整后的供应商余额抵扣金额只能随退回申请人动作提交"
        )
      );
      expect(balance.releaseReservation).not.toHaveBeenCalled();
    }
  );

  it("requires both adjusted balance amount and reason on a finance-director return", async () => {
    const makeHarness = () => {
      const current = harness();
      current.tx.$queryRaw
        .mockResolvedValueOnce([version])
        .mockResolvedValueOnce([
          {
            ...draftPayment,
            status: "approval_pending",
            submittedAt: new Date()
          }
        ])
        .mockResolvedValueOnce([
          {
            id: "approval-1",
            status: "approval_pending",
            currentNodeIndex: 0,
            applicantUserId: "material-1",
            frozenNodes: [
              {
                name: "财务主管审批",
                mode: "any",
                roleKeys: ["finance_director"]
              }
            ]
          }
        ]);
      role(current.tx, "finance_director");
      return current;
    };
    const missingAmount = makeHarness();
    await expect(
      missingAmount.service.review("payment-1", "finance-1", {
        decision: "return_to_applicant",
        comment: "需要减少抵扣"
      })
    ).rejects.toEqual(
      new BadRequestException("财务主管退回付款申请时必须指定调整后的供应商余额抵扣金额")
    );

    const missingReason = makeHarness();
    await expect(
      missingReason.service.review("payment-1", "finance-1", {
        decision: "return_to_applicant",
        adjustedSupplierBalanceAmountCents: "0"
      })
    ).rejects.toEqual(
      new BadRequestException("财务主管调整供应商余额抵扣时必须填写原因")
    );
  });

  it("rejects finance adjustment above settlement or the latest available balance after release", async () => {
    const { service, tx, balance } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        {
          ...draftPayment,
          status: "approval_pending",
          settlementAmountCents: 8_000n,
          supplierBalanceAmountCents: 3_000n,
          companyPaymentAmountCents: 5_000n,
          submittedAt: new Date()
        }
      ])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 0,
          applicantUserId: "material-1",
          frozenNodes: [
            {
              name: "财务主管审批",
              mode: "any",
              roleKeys: ["finance_director"]
            }
          ]
        }
      ]);
    role(tx, "finance_director");
    balance.releaseReservation.mockResolvedValue({
      released: true,
      amountCents: 3_000n
    });
    balance.suggestionWithClient.mockResolvedValue({
      availableBalanceAmountCents: "2000",
      suggestedBalanceAmountCents: "2000"
    });

    await expect(
      service.review("payment-1", "finance-1", {
        decision: "return_to_applicant",
        comment: "只允许少量抵扣",
        adjustedSupplierBalanceAmountCents: "2500"
      })
    ).rejects.toEqual(
      new BadRequestException(
        "调整后的供应商余额抵扣金额不能超过当前可用供应商余额"
      )
    );
    expect(tx.spotProcurementPayment.update).not.toHaveBeenCalled();
  });

  it("blocks a handler from submitting below the latest suggestion without a finance-bound override reason", async () => {
    const { service, tx, balance } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        completePayment({
          settlementAmountCents: 8_000n,
          supplierBalanceAmountCents: 1_000n,
          companyPaymentAmountCents: 7_000n,
          paymentNote: "申请付款"
        })
      ]);
    role(tx, "material_staff");
    balance.suggestionWithClient.mockResolvedValue({
      availableBalanceAmountCents: "5000",
      suggestedBalanceAmountCents: "5000"
    });

    await expect(
      service.submit("payment-1", "material-1")
    ).rejects.toEqual(
      new BadRequestException(
        "本次供应商余额抵扣低于系统建议，请先由财务主管退回并指定调整金额"
      )
    );
    expect(balance.reserve).not.toHaveBeenCalled();
  });

  it("allows the handler to submit the finance-adjusted draft unchanged and freezes the reason", async () => {
    const { service, tx, balance, audit } = harness();
    const financeDraft = completePayment({
      settlementAmountCents: 8_000n,
      supplierBalanceAmountCents: 1_000n,
      companyPaymentAmountCents: 7_000n,
      paymentNote: "申请付款",
      balanceOverrideReason: "项目现金安排需要保留供应商余额"
    });
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([financeDraft]);
    role(tx, "material_staff");
    balance.suggestionWithClient.mockResolvedValue({
      availableBalanceAmountCents: "5000",
      suggestedBalanceAmountCents: "5000"
    });
    balance.reserve.mockResolvedValue({
      reservationId: "reservation-2",
      amountCents: 1_000n
    });
    tx.spotProcurementPayment.update.mockResolvedValue({
      ...financeDraft,
      status: "approval_pending",
      submittedAt: new Date()
    });

    mockConfiguredApprovalAssignments(tx);
    const result = await service.submit("payment-1", "material-1");

    expect(result.status).toBe("approval_pending");
    expect(tx.spotProcurementPayment.update).toHaveBeenCalledWith({
      where: { id: "payment-1" },
      data: expect.objectContaining({
        status: "approval_pending",
        supplierBalanceAmountCents: 1_000n,
        balanceOverrideReason: "项目现金安排需要保留供应商余额"
      })
    });
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "spot_procurement.payment.approval.submit",
        metadata: expect.objectContaining({
          suggestedBalanceAmountCents: "5000",
          balanceOverrideReason: "项目现金安排需要保留供应商余额"
        })
      })
    );
  });

  it("preserves the finance reason when the handler raises but remains below suggestion, and rejects any later decrease", async () => {
    const { service, tx, balance } = harness();
    const financeDraft = {
      ...draftPayment,
      settlementAmountCents: 8_000n,
      supplierBalanceAmountCents: 1_000n,
      companyPaymentAmountCents: 7_000n,
      paymentPath: "supplier_direct",
      balanceOverrideReason: "项目现金安排需要保留供应商余额"
    };
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([financeDraft]);
    role(tx, "material_staff");
    balance.suggestionWithClient.mockResolvedValue({
      availableBalanceAmountCents: "5000",
      suggestedBalanceAmountCents: "5000"
    });
    tx.spotProcurementPayment.update.mockResolvedValue({
      ...financeDraft,
      supplierBalanceAmountCents: 2_000n,
      companyPaymentAmountCents: 6_000n
    });

    await service.updateDraft("payment-1", "material-1", {
      supplierBalanceAmountCents: "2000",
      companyPaymentAmountCents: "6000"
    });
    expect(tx.spotProcurementPayment.update).toHaveBeenCalledWith({
      where: { id: "payment-1" },
      data: expect.objectContaining({
        supplierBalanceAmountCents: 2_000n,
        balanceOverrideReason: "项目现金安排需要保留供应商余额"
      })
    });

    const lower = harness();
    lower.tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        {
          ...financeDraft,
          supplierBalanceAmountCents: 2_000n,
          companyPaymentAmountCents: 6_000n
        }
      ]);
    role(lower.tx, "material_staff");
    lower.balance.suggestionWithClient.mockResolvedValue({
      availableBalanceAmountCents: "5000",
      suggestedBalanceAmountCents: "5000"
    });
    await expect(
      lower.service.updateDraft("payment-1", "material-1", {
        supplierBalanceAmountCents: "1500",
        companyPaymentAmountCents: "6500"
      })
    ).rejects.toEqual(
      new BadRequestException(
        "经办人不能把供应商余额抵扣金额降到财务主管指定金额以下，请再次提交财务主管调整"
      )
    );
  });

  it("clears the finance override reason after the handler restores balance use to the latest system suggestion", async () => {
    const { service, tx, balance } = harness();
    const financeDraft = {
      ...draftPayment,
      settlementAmountCents: 8_000n,
      supplierBalanceAmountCents: 1_000n,
      companyPaymentAmountCents: 7_000n,
      paymentPath: "supplier_direct",
      balanceOverrideReason: "项目现金安排需要保留供应商余额"
    };
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([financeDraft]);
    role(tx, "material_staff");
    balance.suggestionWithClient.mockResolvedValue({
      availableBalanceAmountCents: "5000",
      suggestedBalanceAmountCents: "5000"
    });
    tx.spotProcurementPayment.update.mockResolvedValue({
      ...financeDraft,
      supplierBalanceAmountCents: 5_000n,
      companyPaymentAmountCents: 3_000n,
      balanceOverrideReason: null
    });

    await service.updateDraft("payment-1", "material-1", {
      supplierBalanceAmountCents: "5000",
      companyPaymentAmountCents: "3000"
    });
    expect(tx.spotProcurementPayment.update).toHaveBeenCalledWith({
      where: { id: "payment-1" },
      data: expect.objectContaining({
        supplierBalanceAmountCents: 5_000n,
        balanceOverrideReason: null
      })
    });
  });

  it("allows only an exact latest-suggestion decrease when availability falls below the finance floor and audits the system adjustment", async () => {
    const { service, tx, balance, audit } = harness();
    const financeDraft = completePayment({
      settlementAmountCents: 8_000n,
      supplierBalanceAmountCents: 1_000n,
      companyPaymentAmountCents: 7_000n,
      balanceOverrideReason: "财务指定保留现金"
    });
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([financeDraft]);
    role(tx, "material_staff");
    balance.suggestionWithClient.mockResolvedValue({
      availableBalanceAmountCents: "500",
      suggestedBalanceAmountCents: "500"
    });
    tx.spotProcurementPayment.update.mockResolvedValue({
      ...financeDraft,
      supplierBalanceAmountCents: 500n,
      companyPaymentAmountCents: 7_500n,
      balanceOverrideReason: null
    });

    await service.updateDraft("payment-1", "material-1", {
      supplierBalanceAmountCents: "500",
      companyPaymentAmountCents: "7500"
    });

    expect(tx.spotProcurementPayment.update).toHaveBeenCalledWith({
      where: { id: "payment-1" },
      data: expect.objectContaining({
        supplierBalanceAmountCents: 500n,
        balanceOverrideReason: null
      })
    });
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "spot_procurement.payment.balance.system_adjust",
        businessId: "payment-1",
        metadata: expect.objectContaining({
          procurementVersionId: "version-1",
          oldSupplierBalanceAmountCents: "1000",
          financeFloorAmountCents: "1000",
          latestSuggestedBalanceAmountCents: "500",
          reason: "供应商可用余额变化，按最新系统建议同步降低抵扣金额"
        })
      })
    );
  });

  it("does not treat a handler-driven settlement reduction as a system-constrained floor adjustment", async () => {
    const { service, tx, balance, audit } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        completePayment({
          settlementAmountCents: 8_000n,
          supplierBalanceAmountCents: 1_000n,
          companyPaymentAmountCents: 7_000n,
          balanceOverrideReason: "财务指定保留现金"
        })
      ]);
    role(tx, "material_staff");
    balance.suggestionWithClient.mockResolvedValue({
      availableBalanceAmountCents: "500",
      suggestedBalanceAmountCents: "500"
    });

    await expect(
      service.updateDraft("payment-1", "material-1", {
        settlementAmountCents: "500",
        supplierBalanceAmountCents: "500",
        companyPaymentAmountCents: "0"
      })
    ).rejects.toThrow(
      "经办人不能把供应商余额抵扣金额降到财务主管指定金额以下，请再次提交财务主管调整"
    );
    expect(audit.record).not.toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "spot_procurement.payment.balance.system_adjust"
      })
    );
  });

  it("does not clear a finance override merely because the handler raises above the latest suggestion, preventing a two-step decrease", async () => {
    const raised = harness();
    const financeDraft = completePayment({
      settlementAmountCents: 8_000n,
      supplierBalanceAmountCents: 1_000n,
      companyPaymentAmountCents: 7_000n,
      balanceOverrideReason: "财务指定保留现金"
    });
    raised.tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([financeDraft]);
    role(raised.tx, "material_staff");
    raised.balance.suggestionWithClient.mockResolvedValue({
      availableBalanceAmountCents: "500",
      suggestedBalanceAmountCents: "500"
    });
    raised.tx.spotProcurementPayment.update.mockResolvedValue({
      ...financeDraft,
      supplierBalanceAmountCents: 1_500n,
      companyPaymentAmountCents: 6_500n
    });

    await raised.service.updateDraft("payment-1", "material-1", {
      supplierBalanceAmountCents: "1500",
      companyPaymentAmountCents: "6500"
    });
    expect(raised.tx.spotProcurementPayment.update).toHaveBeenCalledWith({
      where: { id: "payment-1" },
      data: expect.objectContaining({
        balanceOverrideReason: "财务指定保留现金"
      })
    });

    const lowered = harness();
    lowered.tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        {
          ...financeDraft,
          supplierBalanceAmountCents: 1_500n,
          companyPaymentAmountCents: 6_500n
        }
      ]);
    role(lowered.tx, "material_staff");
    lowered.balance.suggestionWithClient.mockResolvedValue({
      availableBalanceAmountCents: "500",
      suggestedBalanceAmountCents: "500"
    });
    await expect(
      lowered.service.updateDraft("payment-1", "material-1", {
        supplierBalanceAmountCents: "700",
        companyPaymentAmountCents: "7300"
      })
    ).rejects.toThrow(
      "经办人不能把供应商余额抵扣金额降到财务主管指定金额以下，请再次提交财务主管调整"
    );
  });

  it("keeps the finance override when the handler only edits the payment note", async () => {
    const { service, tx, balance } = harness();
    const financeDraft = completePayment({
      settlementAmountCents: 8_000n,
      supplierBalanceAmountCents: 1_000n,
      companyPaymentAmountCents: 7_000n,
      balanceOverrideReason: "财务指定保留现金"
    });
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([financeDraft]);
    role(tx, "material_staff");
    balance.suggestionWithClient.mockResolvedValue({
      availableBalanceAmountCents: "500",
      suggestedBalanceAmountCents: "500"
    });
    tx.spotProcurementPayment.update.mockResolvedValue({
      ...financeDraft,
      paymentNote: "只修改付款备注"
    });

    await service.updateDraft("payment-1", "material-1", {
      paymentNote: "只修改付款备注"
    });

    expect(tx.spotProcurementPayment.update).toHaveBeenCalledWith({
      where: { id: "payment-1" },
      data: expect.objectContaining({
        supplierBalanceAmountCents: 1_000n,
        balanceOverrideReason: "财务指定保留现金"
      })
    });
  });

  it("rejects submit with a fixed re-adjust message when the latest suggestion changed again", async () => {
    const { service, tx, balance } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        completePayment({
          settlementAmountCents: 8_000n,
          supplierBalanceAmountCents: 500n,
          companyPaymentAmountCents: 7_500n,
          balanceOverrideReason: null
        })
      ]);
    role(tx, "material_staff");
    balance.suggestionWithClient.mockResolvedValue({
      availableBalanceAmountCents: "400",
      suggestedBalanceAmountCents: "400"
    });

    await expect(
      service.submit("payment-1", "material-1")
    ).rejects.toThrow(
      "供应商可用余额已变化，请将抵扣金额调整为最新系统建议后重新提交"
    );
    expect(balance.reserve).not.toHaveBeenCalled();
  });

  it("applicant withdrawal releases once, keeps old submission immutable and creates a new draft", async () => {
    const { service, tx, balance, approvalForms } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        { ...draftPayment, status: "approval_pending", submittedAt: new Date() }
      ])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 0,
          applicantUserId: "material-1",
          frozenNodes: []
        }
      ]);
    tx.spotProcurementPayment.update.mockResolvedValue({
      ...draftPayment,
      status: "withdrawn"
    });
    tx.spotProcurementPayment.create.mockResolvedValue({
      ...draftPayment,
      id: "payment-2",
      code: "LXCG-001-V1-P002"
    });
    role(tx, "material_staff");

    await service.withdrawApproval("payment-1", "material-1");

    expect(balance.releaseReservation).toHaveBeenCalledTimes(1);
    expect(tx.spotProcurementPayment.update).toHaveBeenCalledWith({
      where: { id: "payment-1" },
      data: expect.objectContaining({ status: "withdrawn" })
    });
    expect(tx.spotProcurementPayment.update).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ submittedAt: null })
      })
    );
    expect(tx.spotProcurementPayment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        draftOrigin: "approval_withdrawal_clone",
        sourcePaymentId: "payment-1"
      })
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "withdraw" })
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.not.objectContaining({
        approvedRoleKey: expect.anything(),
        representedUserId: expect.anything(),
        signatureFileIdSnapshot: expect.anything(),
        signatureSha256Snapshot: expect.anything(),
        signatureVersionIdSnapshot: expect.anything()
      })
    });
    expect(approvalForms.tryRefreshLatestForBusiness).toHaveBeenCalledWith(
      "spot_procurement_payment",
      "payment-1",
      "material-1",
      "approval.withdraw"
    );
  });

  it("aborts withdrawal before writing any approval or payment fact when balance release fails", async () => {
    const { service, tx, balance, audit } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        {
          ...draftPayment,
          status: "approval_pending",
          supplierBalanceAmountCents: 3_000n,
          companyPaymentAmountCents: 7_000n,
          submittedAt: new Date()
        }
      ])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 0,
          applicantUserId: "material-1",
          frozenNodes: []
        }
      ]);
    role(tx, "material_staff");
    balance.releaseReservation.mockRejectedValue(
      new ConflictException(
        "供应商余额预留状态异常，请联系财务处理"
      )
    );

    await expect(
      service.withdrawApproval("payment-1", "material-1")
    ).rejects.toThrow("供应商余额预留状态异常，请联系财务处理");

    expect(balance.releaseReservation).toHaveBeenCalledWith(
      tx,
      {
        paymentId: "payment-1",
        expectedAmountCents: 3_000n,
        expectedProjectId: "project-1",
        expectedSupplierKey: "party:party-1",
        actorUserId: "material-1",
        reason: "采购经办人撤回付款审批"
      }
    );
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(tx.spotProcurementPayment.update).not.toHaveBeenCalled();
    expect(tx.spotProcurementPayment.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("blocks payment withdrawal once an approver has approved in the current round", async () => {
    const { service, tx, balance, audit } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        { ...draftPayment, status: "approval_pending", submittedAt: new Date() }
      ])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 1,
          applicantUserId: "material-1",
          frozenNodes: [
            { name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: ["project_manager"] },
            { name: "财务主管", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [] }
          ]
        }
      ]);
    role(tx, "material_staff");

    await expect(
      service.withdrawApproval("payment-1", "material-1")
    ).rejects.toThrow("已有审批人同意，当前不可自行撤回，请联系后续审批人退回");
    expect(balance.releaseReservation).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.spotProcurementPayment.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("voids a non-executed approved payment and releases its balance reservation", async () => {
    const { service, tx, balance, audit, approvalForms } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        {
          ...draftPayment,
          status: "approved_pending_payment",
          submittedAt: new Date(),
          approvedAt: new Date()
        }
      ]);
    role(tx, "finance_director");
    tx.spotProcurementPayment.updateMany.mockResolvedValue({ count: 1 });

    const result = await service.voidPayment(
      "payment-1",
      "finance-1",
      "采购已取消"
    );

    expect(result.status).toBe("voided");
    expect(tx.spotProcurementPayment.updateMany).toHaveBeenCalledWith({
      where: {
        id: "payment-1",
        status: "approved_pending_payment"
      },
      data: expect.objectContaining({
        status: "voided",
        invalidatedByUserId: "finance-1",
        invalidatedReason: "采购已取消"
      })
    });
    expect(balance.releaseReservation).toHaveBeenCalledWith(
      tx,
      {
        paymentId: "payment-1",
        expectedAmountCents: 0n,
        expectedProjectId: "project-1",
        expectedSupplierKey: "party:party-1",
        actorUserId: "finance-1",
        reason: "付款申请作废：采购已取消"
      }
    );
    expect(approvalForms.tryRefreshLatestForBusiness).toHaveBeenCalledWith(
      "spot_procurement_payment",
      "payment-1",
      "finance-1",
      "approval.void"
    );
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "spot_procurement.payment.void",
        metadata: expect.objectContaining({
          fromStatus: "approved_pending_payment",
          reason: "采购已取消"
        })
      })
    );
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
  });

  it("voids an approval-pending payment without inventing an approval identity or signature", async () => {
    const { service, tx } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        {
          ...draftPayment,
          status: "approval_pending",
          submittedAt: new Date()
        }
      ])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 1,
          applicantUserId: "material-1",
          frozenNodes: []
        }
      ]);
    role(tx, "finance_director");
    tx.approvalInstance.updateMany.mockResolvedValue({ count: 1 });
    tx.spotProcurementPayment.updateMany.mockResolvedValue({ count: 1 });

    await expect(
      service.voidPayment("payment-1", "finance-1", "采购已取消")
    ).resolves.toMatchObject({ status: "voided" });

    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        approvalInstanceId: "approval-1",
        action: "void",
        actorUserId: "finance-1"
      })
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.not.objectContaining({
        approvedRoleKey: expect.anything(),
        representedUserId: expect.anything(),
        signatureFileIdSnapshot: expect.anything(),
        signatureSha256Snapshot: expect.anything(),
        signatureVersionIdSnapshot: expect.anything()
      })
    });
  });

  it("aborts voiding before writing any terminal fact when balance release fails", async () => {
    const { service, tx, balance, audit } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        {
          ...draftPayment,
          status: "approved_pending_payment",
          supplierBalanceAmountCents: 3_000n,
          companyPaymentAmountCents: 7_000n,
          submittedAt: new Date(),
          approvedAt: new Date()
        }
      ]);
    role(tx, "finance_director");
    balance.releaseReservation.mockRejectedValue(
      new ConflictException(
        "供应商余额预留状态异常，请联系财务处理"
      )
    );

    await expect(
      service.voidPayment("payment-1", "finance-1", "采购已取消")
    ).rejects.toThrow("供应商余额预留状态异常，请联系财务处理");

    expect(balance.releaseReservation).toHaveBeenCalledWith(
      tx,
      {
        paymentId: "payment-1",
        expectedAmountCents: 3_000n,
        expectedProjectId: "project-1",
        expectedSupplierKey: "party:party-1",
        actorUserId: "finance-1",
        reason: "付款申请作废：采购已取消"
      }
    );
    expect(tx.spotProcurementPayment.updateMany).not.toHaveBeenCalled();
    expect(tx.approvalInstance.updateMany).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it.each([
    "returned",
    "rejected",
    "withdrawn",
    "voided",
    "invalidated"
  ])("keeps terminal payment status %s immutable during void", async (status) => {
    const { service, tx, balance } = harness();
    tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([{ ...draftPayment, status }]);
    role(tx, "finance_director");

    await expect(
      service.voidPayment("payment-1", "finance-1", "不得覆盖终态")
    ).rejects.toThrow("当前付款申请状态不允许作废");
    expect(balance.releaseReservation).not.toHaveBeenCalled();
    expect(tx.spotProcurementPayment.updateMany).not.toHaveBeenCalled();
  });

  it("stops voiding when the payment or approval state CAS loses a concurrent race", async () => {
    const paymentRace = harness();
    paymentRace.tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        { ...draftPayment, status: "approved_pending_payment" }
      ]);
    role(paymentRace.tx, "finance_director");
    paymentRace.tx.spotProcurementPayment.updateMany.mockResolvedValue({
      count: 0
    });
    await expect(
      paymentRace.service.voidPayment(
        "payment-1",
        "finance-1",
        "并发测试"
      )
    ).rejects.toThrow("付款状态已变化，请重试付款作废");
    expect(paymentRace.balance.releaseReservation).toHaveBeenCalledWith(
      paymentRace.tx,
      {
        paymentId: "payment-1",
        expectedAmountCents: 0n,
        expectedProjectId: "project-1",
        expectedSupplierKey: "party:party-1",
        actorUserId: "finance-1",
        reason: "付款申请作废：并发测试"
      }
    );

    const approvalRace = harness();
    approvalRace.tx.approvalInstance.updateMany.mockResolvedValue({
      count: 0
    });
    approvalRace.tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        { ...draftPayment, status: "approval_pending" }
      ])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 0,
          applicantUserId: "material-1",
          frozenNodes: []
        }
      ]);
    role(approvalRace.tx, "finance_director");
    await expect(
      approvalRace.service.voidPayment(
        "payment-1",
        "finance-1",
        "并发测试"
      )
    ).rejects.toThrow("付款审批状态已变化，请重试付款作废");
    expect(approvalRace.balance.releaseReservation).toHaveBeenCalledWith(
      approvalRace.tx,
      {
        paymentId: "payment-1",
        expectedAmountCents: 0n,
        expectedProjectId: "project-1",
        expectedSupplierKey: "party:party-1",
        actorUserId: "finance-1",
        reason: "付款申请作废：并发测试"
      }
    );
  });

  it("does not expose a direct version-invalidation shortcut for active payments", () => {
    const { service } = harness();
    expect(
      (
        service as unknown as {
          invalidateForVersionChange?: unknown;
        }
      ).invalidateForVersionChange
    ).toBeUndefined();
  });

  it.each([["2026-11-05", "2026-11-04T16:00:00.000Z"], ["2026-11-04T11:15:00-05:00", "2026-11-04T16:15:00.000Z"]])("persists HTTP spot payment date %s through the existing synthetic transaction", async (paidAt, expected) => {
    jest.useFakeTimers({ now: new Date("2026-11-04T16:30:00Z"), doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "clearImmediate", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "hrtime", "performance"] });
    const current = executionHarness();
    Reflect.set(current.service, "operatingSources", { appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(null) });
    current.tx.spotProcurementPaymentExecution.create.mockImplementation(async ({ data }) => ({ id: "execution-1", ...data, voidedAt: null, voidedByUserId: null, voidReason: null, createdAt: new Date() }));
    const module = await Test.createTestingModule({ controllers: [SpotProcurementPaymentController], providers: [{ provide: SpotProcurementPaymentService, useValue: current.service }, { provide: SpotProcurementReadService, useValue: {} }, { provide: SpotProcurementSettlementService, useValue: {} }, { provide: FileService, useValue: current.files }] }).compile();
    const app = module.createNestApplication({ logger: false }); app.use((request: { user?: unknown }, _response: unknown, next: () => void) => { request.user = { id: "finance-1" }; next(); });
    try {
      await app.listen(0, "127.0.0.1"); const url = `${await app.getUrl()}/spot-procurement-payments/payment-1/executions`;
      const body = { ...validExecutionInput(), paidAt };
      const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect(response.status).toBe(201); expect((await response.json()).execution.paidAt).toBe(expected);
      expect(current.tx.spotProcurementPaymentExecution.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ paidAt: new Date(expected) }) }));
      current.tx.spotProcurementPaymentExecution.create.mockClear(); current.prisma.$transaction.mockClear();
      const future = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, paidAt: "2026-11-05T00:31:00+08:00" }) });
      expect(future.status).toBe(400); expect(current.tx.spotProcurementPaymentExecution.create).not.toHaveBeenCalled(); expect(current.prisma.$transaction).not.toHaveBeenCalled();
    } finally { await app.close(); jest.useRealTimers(); }
  });

  it("records a partial company payment by current-project finance staff and preserves supplier-balance facts", async () => {
    const current = executionHarness();
    const input = validExecutionInput();
    const operatingSources = {
      appendConfirmedSourceIfEnabledInTransaction: jest
        .fn()
        .mockResolvedValue(null)
    };
    Object.assign(
      current.service as unknown as { operatingSources: typeof operatingSources },
      { operatingSources }
    );

    const result = await current.service.recordExecution(
      "payment-1",
      "finance-1",
      input
    );

    expect(current.auth.confirmPassword).toHaveBeenCalledWith(
      "finance-1",
      "Current@123"
    );
    expect(
      current.files.assertCanDownloadFileById
    ).toHaveBeenCalledWith("file-voucher", "finance-1");
    expect(current.files.assertCanDownloadFile).toHaveBeenCalledWith(
      current.tx,
      "file-voucher",
      "finance-1"
    );
    expect(
      current.tx.spotProcurementPaymentExecution.create
    ).toHaveBeenCalledWith({
      data: {
        paymentId: "payment-1",
        amountCents: 4_000n,
        paidAt: new Date(input.paidAt),
        paymentMethod: "bank_transfer",
        executedByUserId: "finance-1",
        voucherFileId: "file-voucher",
        idempotencyKey: "spot-execution-key-1"
      }
    });
    expect(current.projectFunding.lockFundingContext).toHaveBeenCalledWith(
      current.tx,
      "project-1"
    );
    expect(
      current.projectFunding.lockFundingContext.mock.invocationCallOrder[0]
    ).toBeLessThan(
      current.tx.$queryRaw.mock.invocationCallOrder[0]
    );
    expect(current.projectFunding.allocateExecution).toHaveBeenCalledWith(
      current.tx,
      {
        projectId: "project-1",
        executionType: "spot_procurement_payment_execution",
        executionId: "execution-1",
        businessType: "spot_procurement_payment",
        businessId: "payment-1",
        amountCents: 4_000n,
        occurredAt: new Date(input.paidAt),
        actorUserId: "finance-1"
      }
    );
    expect(
      current.projectFunding.allocateExecution.mock.invocationCallOrder[0]
    ).toBeLessThan(
      current.tx.spotProcurementPayment.updateMany.mock.invocationCallOrder[0]
    );
    expect(
      current.tx.spotProcurementPayment.updateMany
    ).toHaveBeenCalledWith({
      where: {
        id: "payment-1",
        status: "approved_pending_payment",
        paidAmountCents: 0n,
        companyPaymentAmountCents: 10_000n,
        canceledCompanyPaymentAmountCents: 0n
      },
      data: {
        paidAmountCents: 4_000n,
        status: "partially_paid"
      }
    });
    expect(
      operatingSources.appendConfirmedSourceIfEnabledInTransaction
    ).toHaveBeenCalledWith(
      current.tx,
      {
        projectId: "project-1",
        sourceType: "spot_procurement_payment_execution",
        sourceBusinessId: "execution-1"
      },
      "finance-1"
    );
    expect(
      current.tx.spotProcurementPayment.updateMany
    ).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          executedSupplierBalanceAmountCents: expect.anything()
        })
      })
    );
    expect(result).toEqual(
      expect.objectContaining({
        execution: expect.objectContaining({
          id: "execution-1",
          amountCents: "4000",
          voucherFileId: "file-voucher"
        }),
        payment: expect.objectContaining({
          id: "payment-1",
          status: "partially_paid",
          paidAmountCents: "4000",
          remainingCompanyPaymentAmountCents: "6000"
        })
      })
    );
    const auditInput = current.audit.record.mock.calls.at(-1)?.[1] as {
      metadata?: Record<string, unknown>;
    };
    expect(auditInput.metadata).toEqual(
      expect.objectContaining({
        executionId: "execution-1",
        amountCents: "4000",
        paymentMethod: "bank_transfer",
        voucherFileId: "file-voucher",
        paidAmountCents: "4000",
        remainingCompanyPaymentAmountCents: "6000",
        fundingAllocation: expect.any(Object)
      })
    );
    expect(JSON.stringify(auditInput)).not.toContain("Current@123");
    expect(current.approvalForms.tryRefreshLatestForBusiness).toHaveBeenCalledWith(
      "spot_procurement_payment",
      "payment-1",
      "finance-1",
      "payment.execution.record"
    );
    expect(current.prisma.$transaction.mock.invocationCallOrder[0]).toBeLessThan(
      current.approvalForms.tryRefreshLatestForBusiness.mock.invocationCallOrder[0]
    );
    expect(current.closure.recalculateAndClose).toHaveBeenCalledWith(
      current.tx,
      "procurement-1",
      "payment.execution.record",
      "finance-1"
    );
  });

  it("records current actual-purchase payment without opening or closing a legacy receipt", async () => {
    const payment = approvedExecutionPayment({
      paymentType: "company_direct",
      payerCompanyEntityId: "company-1",
      payerCompanyNameSnapshot: "云南建工集团",
      payeeNameSnapshot: "昆明建材商行"
    });
    const current = executionHarness({ payment, requestProtocolVersion: 2 });
    const input = validExecutionInput({
      voucherFileId: undefined,
      voucherFileIds: ["file-voucher-a", "file-voucher-b"],
      paymentChannelId: "channel-bank"
    });
    current.tx.fileObject.findMany.mockResolvedValue([
      { id: "file-voucher-a", storageStatus: "active", uploadedByUserId: "finance-1" },
      { id: "file-voucher-b", storageStatus: "active", uploadedByUserId: "finance-1" }
    ]);
    current.tx.spotProcurementPaymentMethodOption.findMany.mockResolvedValue([
      { paymentMethod: "bank_transfer" }
    ]);
    current.tx.spotProcurementPaymentChannel.findMany.mockResolvedValue([
      { id: "channel-bank", channelType: "bank_transfer" }
    ]);
    current.tx.spotProcurementPaymentExecution.create.mockResolvedValue({
      id: "execution-real-1",
      paymentId: "payment-1",
      amountCents: 4_000n,
      paidAt: new Date(input.paidAt),
      paymentMethod: "bank_transfer",
      paymentChannelId: "channel-bank",
      executedByUserId: "finance-1",
      voucherFileId: null,
      idempotencyKey: input.idempotencyKey
    });

    const result = await current.service.recordExecution("payment-1", "finance-1", input);

    expect(current.tx.spotProcurementPaymentExecution.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        paymentChannelId: "channel-bank",
        voucherFileId: null
      })
    });
    expect(current.tx.spotProcurementPaymentExecutionVoucher.createMany).toHaveBeenCalledWith({
      data: [
        {
          paymentExecutionId: "execution-real-1",
          fileId: "file-voucher-a",
          sortOrder: 1,
          uploadedByUserId: "finance-1"
        },
        {
          paymentExecutionId: "execution-real-1",
          fileId: "file-voucher-b",
          sortOrder: 2,
          uploadedByUserId: "finance-1"
        }
      ]
    });
    expect(current.closure.recalculateAndClose).not.toHaveBeenCalled();
    expect(result.execution).toEqual(
      expect.objectContaining({
        paymentChannelId: "channel-bank",
        voucherFileIds: ["file-voucher-a", "file-voucher-b"]
      })
    );
  });

  it("skips legacy auto-closure when executing a direct_v2 payment attached to a V1 procurement", async () => {
    const payment = approvedExecutionPayment({
      draftOrigin: "direct_v2",
      paymentType: "company_direct",
      payerCompanyEntityId: "company-1",
      payerCompanyNameSnapshot: "云南建工集团",
      payeeNameSnapshot: "昆明建材商行"
    });
    const current = executionHarness({ payment, requestProtocolVersion: 1 });
    const input = validExecutionInput({
      voucherFileId: undefined,
      voucherFileIds: ["file-voucher-v1-direct"],
      paymentChannelId: "channel-bank"
    });
    current.tx.fileObject.findMany.mockResolvedValue([
      { id: "file-voucher-v1-direct", storageStatus: "active", uploadedByUserId: "finance-1" }
    ]);
    current.tx.spotProcurementPaymentMethodOption.findMany.mockResolvedValue([
      { paymentMethod: "bank_transfer" }
    ]);
    current.tx.spotProcurementPaymentChannel.findMany.mockResolvedValue([
      { id: "channel-bank", channelType: "bank_transfer" }
    ]);
    current.tx.spotProcurementPaymentExecution.create.mockResolvedValue({
      id: "execution-direct-v1-1",
      paymentId: "payment-1",
      amountCents: 4_000n,
      paidAt: new Date(input.paidAt),
      paymentMethod: "bank_transfer",
      paymentChannelId: "channel-bank",
      executedByUserId: "finance-1",
      voucherFileId: null,
      idempotencyKey: input.idempotencyKey
    });

    await current.service.recordExecution("payment-1", "finance-1", input);

    expect(current.closure.recalculateAndClose).not.toHaveBeenCalled();
  });

  it.each([
    { paymentMethod: "cash" as const, paymentChannelId: "channel-cash" },
    { paymentMethod: "bank_transfer" as const, paymentChannelId: "channel-bank" }
  ])(
    "requires an uploaded voucher before recording a real-form $paymentMethod execution",
    async ({ paymentMethod, paymentChannelId }) => {
      const current = executionHarness({
        payment: approvedExecutionPayment({
          paymentType: "company_direct",
          payerCompanyEntityId: "company-1",
          payerCompanyNameSnapshot: "云南建工集团",
          payeeNameSnapshot: "昆明建材商行"
        })
      });

      await expect(
        current.service.recordExecution(
          "payment-1",
          "finance-1",
          validExecutionInput({
            paymentMethod,
            paymentChannelId,
            voucherFileId: undefined,
            voucherFileIds: []
          })
        )
      ).rejects.toThrow("付款凭证不能为空");
      expect(current.prisma.$transaction).not.toHaveBeenCalled();
      expect(current.tx.spotProcurementPaymentExecution.create).not.toHaveBeenCalled();
      expect(current.tx.spotProcurementPayment.updateMany).not.toHaveBeenCalled();
    }
  );

  it("converts the current payment's own outstanding occupation into paid cash and keeps a company-only payment at paid", async () => {
    const current = executionHarness();
    current.tx.spotProcurementPaymentExecution.create.mockResolvedValue({
      id: "execution-full",
      paymentId: "payment-1",
      amountCents: 10_000n,
      paidAt: new Date(),
      paymentMethod: "cash",
      executedByUserId: "finance-1",
      voucherFileId: "file-voucher",
      idempotencyKey: "spot-execution-full",
      voidedAt: null,
      voidedByUserId: null,
      voidReason: null,
      createdAt: new Date()
    });

    const result = await current.service.recordExecution(
      "payment-1",
      "finance-1",
      validExecutionInput({
        amountCents: "10000",
        paymentMethod: "cash",
        idempotencyKey: "spot-execution-full"
      })
    );

    expect(result.payment.status).toBe("paid");
    expect(
      current.tx.spotProcurementPayment.updateMany
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          paidAmountCents: 10_000n,
          status: "paid"
        }
      })
    );
  });

  it("settles when company payment is recorded after the approved supplier balance was already executed", async () => {
    const current = executionHarness({
      payment: approvedExecutionPayment({
        settlementAmountCents: 10_000n,
        supplierBalanceAmountCents: 4_000n,
        companyPaymentAmountCents: 6_000n,
        executedSupplierBalanceAmountCents: 4_000n
      })
    });
    current.tx.spotProcurementPaymentExecution.create.mockResolvedValue({
      id: "execution-after-balance",
      paymentId: "payment-1",
      amountCents: 6_000n,
      paidAt: new Date(),
      paymentMethod: "bank_transfer",
      executedByUserId: "finance-1",
      voucherFileId: "file-voucher",
      idempotencyKey: "execution-after-balance",
      voidedAt: null,
      voidedByUserId: null,
      voidReason: null,
      createdAt: new Date()
    });

    const result = await current.service.recordExecution(
      "payment-1",
      "finance-1",
      validExecutionInput({
        amountCents: "6000",
        idempotencyKey: "execution-after-balance"
      })
    );

    expect(result.payment.status).toBe("settled");
    expect(
      current.tx.spotProcurementPayment.updateMany
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          paidAmountCents: 6_000n,
          status: "settled"
        }
      })
    );
  });

  it("keeps actual payment arithmetic exact above the JavaScript safe-integer boundary", async () => {
    const amountCents = 9_007_199_254_740_993n;
    const paidAt = new Date(Date.now() - 60_000);
    const current = executionHarness({
      payment: approvedExecutionPayment({
        settlementAmountCents: amountCents,
        companyPaymentAmountCents: amountCents
      }),
      receipts: [amountCents]
    });
    current.tx.spotProcurementPaymentExecution.create.mockResolvedValue({
      id: "execution-bigint",
      paymentId: "payment-1",
      amountCents,
      paidAt,
      paymentMethod: "bank_transfer",
      executedByUserId: "finance-1",
      voucherFileId: "file-voucher",
      idempotencyKey: "spot-execution-bigint",
      voidedAt: null,
      voidedByUserId: null,
      voidReason: null,
      createdAt: new Date()
    });

    const result = await current.service.recordExecution(
      "payment-1",
      "finance-1",
      validExecutionInput({
        amountCents: amountCents.toString(),
        paidAt: paidAt.toISOString(),
        idempotencyKey: "spot-execution-bigint"
      })
    );

    expect(
      current.tx.spotProcurementPayment.updateMany
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          paidAmountCents: amountCents,
          status: "paid"
        }
      })
    );
    expect(result).toEqual(
      expect.objectContaining({
        execution: expect.objectContaining({
          amountCents: amountCents.toString()
        }),
        payment: expect.objectContaining({
          paidAmountCents: amountCents.toString(),
          remainingCompanyPaymentAmountCents: "0"
        })
      })
    );
  });

  it("rolls back payment state and audit when unified project funding is insufficient", async () => {
    const current = executionHarness();
    current.projectFunding.allocateExecution.mockRejectedValue(
      new BadRequestException(
        "项目可用资金不足，当前最多可实际支付 9000 分"
      )
    );

    await expect(
      current.service.recordExecution(
        "payment-1",
        "finance-1",
        validExecutionInput({ amountCents: "10000" })
      )
    ).rejects.toThrow(
      "项目可用资金不足，当前最多可实际支付 9000 分"
    );
    expect(
      current.tx.spotProcurementPaymentExecution.create
    ).toHaveBeenCalled();
    expect(
      current.tx.spotProcurementPayment.updateMany
    ).not.toHaveBeenCalled();
    expect(current.audit.record).not.toHaveBeenCalled();
  });

  it("rejects a changed project funding scope before creating an execution", async () => {
    const current = executionHarness();
    current.tx.spotProcurementPayment.findUnique.mockResolvedValue({
      id: "payment-1",
      projectId: "project-other"
    });

    await expect(
      current.service.recordExecution(
        "payment-1",
        "finance-1",
        validExecutionInput()
      )
    ).rejects.toThrow(
      "零星采购付款的项目资金范围已变化，请刷新后重试"
    );
    expect(
      current.tx.spotProcurementPaymentExecution.create
    ).not.toHaveBeenCalled();
    expect(
      current.projectFunding.allocateExecution
    ).not.toHaveBeenCalled();
  });

  it("allows finance_staff directly and finance_director only with directorProxyReason while rejecting accountant and comprehensive_director on company accounts", async () => {
    const globalOnly = executionHarness({
      projectRoles: [],
      globalRoles: ["finance_staff"]
    });
    await expect(
      globalOnly.service.recordExecution(
        "payment-1",
        "finance-1",
        validExecutionInput()
      )
    ).resolves.toMatchObject({
      payment: { id: "payment-1", status: "partially_paid" }
    });

    const directorWithoutReason = executionHarness({
      projectRoles: ["finance_director"]
    });
    await expect(
      directorWithoutReason.service.recordExecution(
        "payment-1",
        "finance-director-1",
        validExecutionInput()
      )
    ).rejects.toThrow(
      "财务主管代出纳办理对公实付必须填写代办原因（2-500字）"
    );
    expect(
      directorWithoutReason.tx.spotProcurementPaymentExecution.create
    ).not.toHaveBeenCalled();

    const directorWithReason = executionHarness({
      projectRoles: ["finance_director"]
    });
    await expect(
      directorWithReason.service.recordExecution(
        "payment-1",
        "finance-director-1",
        validExecutionInput({
          directorProxyReason: "出纳休假，财务主管代为办理零星采购对公实付"
        })
      )
    ).resolves.toMatchObject({
      payment: { id: "payment-1", status: "partially_paid" }
    });
    expect(directorWithReason.audit.record).toHaveBeenCalledWith(
      directorWithReason.tx,
      expect.objectContaining({
        action: "spot_procurement.payment.execution.record",
        metadata: expect.objectContaining({
          executedAsDirectorProxy: true,
          directorProxyReason: "出纳休假，财务主管代为办理零星采购对公实付"
        })
      })
    );

    const comprehensiveOnCompany = executionHarness({
      globalRoles: ["comprehensive_director"],
      projectRoles: []
    });
    await expect(
      comprehensiveOnCompany.service.recordExecution(
        "payment-1",
        "comp-1",
        validExecutionInput()
      )
    ).rejects.toThrow("综合部主管仅限操作公共现金，不能办理公司对公账户实付");
  });

  it("rejects future dates, zero amounts, inactive vouchers and non-payable statuses before ledger writes", async () => {
    const future = executionHarness();
    await expect(
      future.service.recordExecution(
        "payment-1",
        "finance-1",
        validExecutionInput({
          paidAt: new Date(Date.now() + 60_000).toISOString()
        })
      )
    ).rejects.toThrow("实付日期不能晚于当前时间");

    const zero = executionHarness();
    await expect(
      zero.service.recordExecution(
        "payment-1",
        "finance-1",
        validExecutionInput({ amountCents: "0" })
      )
    ).rejects.toThrow("实付金额必须大于 0");

    const inactiveVoucher = executionHarness();
    inactiveVoucher.tx.fileObject.findUnique.mockResolvedValue({
      id: "file-voucher",
      storageStatus: "replaced",
      uploadedByUserId: "finance-1"
    });
    await expect(
      inactiveVoucher.service.recordExecution(
        "payment-1",
        "finance-1",
        validExecutionInput()
      )
    ).rejects.toThrow("付款凭证当前不可用");

    const draft = executionHarness({
      payment: approvedExecutionPayment({ status: "approval_pending" })
    });
    await expect(
      draft.service.recordExecution(
        "payment-1",
        "finance-1",
        validExecutionInput()
      )
    ).rejects.toThrow("当前付款申请尚未批准，不能登记实际付款");

    for (const current of [future, zero, inactiveVoucher, draft]) {
      expect(
        current.tx.spotProcurementPaymentExecution.create
      ).not.toHaveBeenCalled();
      expect(
        current.tx.spotProcurementPayment.updateMany
      ).not.toHaveBeenCalled();
    }
  });

  it("returns the same execution for an exact idempotent retry and rejects changed facts or actor", async () => {
    const paidAt = new Date(
      validExecutionInput().paidAt
    );
    const exact = executionHarness();
    exact.tx.spotProcurementPaymentExecution.findUnique.mockResolvedValue({
      id: "execution-existing",
      paymentId: "payment-1",
      amountCents: 4_000n,
      paidAt,
      paymentMethod: "bank_transfer",
      executedByUserId: "finance-1",
      voucherFileId: "file-voucher",
      idempotencyKey: "spot-execution-key-1",
      voidedAt: null,
      voidedByUserId: null,
      voidReason: null,
      createdAt: new Date()
    });
    const result = await exact.service.recordExecution(
      "payment-1",
      "finance-1",
      validExecutionInput({ paidAt: paidAt.toISOString() })
    );
    expect(result.execution.id).toBe("execution-existing");
    expect(
      exact.tx.spotProcurementPaymentExecution.create
    ).not.toHaveBeenCalled();
    expect(
      exact.tx.spotProcurementPayment.updateMany
    ).not.toHaveBeenCalled();
    expect(exact.audit.record).not.toHaveBeenCalled();
    expect(exact.projectFunding.allocateExecution).toHaveBeenCalledWith(
      exact.tx,
      {
        projectId: "project-1",
        executionType: "spot_procurement_payment_execution",
        executionId: "execution-existing",
        businessType: "spot_procurement_payment",
        businessId: "payment-1",
        amountCents: 4_000n,
        occurredAt: paidAt,
        actorUserId: "finance-1"
      }
    );

    const changed = executionHarness();
    changed.tx.spotProcurementPaymentExecution.findUnique.mockResolvedValue({
      id: "execution-existing",
      paymentId: "payment-1",
      amountCents: 3_000n,
      paidAt,
      paymentMethod: "bank_transfer",
      executedByUserId: "finance-1",
      voucherFileId: "file-voucher",
      idempotencyKey: "spot-execution-key-1",
      voidedAt: null,
      voidedByUserId: null,
      voidReason: null,
      createdAt: new Date()
    });
    await expect(
      changed.service.recordExecution(
        "payment-1",
        "finance-1",
        validExecutionInput({ paidAt: paidAt.toISOString() })
      )
    ).rejects.toThrow("幂等键已用于不同的实际付款事实");

    const actor = executionHarness();
    actor.tx.spotProcurementPaymentExecution.findUnique.mockResolvedValue({
      id: "execution-existing",
      paymentId: "payment-1",
      amountCents: 4_000n,
      paidAt,
      paymentMethod: "bank_transfer",
      executedByUserId: "other-finance",
      voucherFileId: "file-voucher",
      idempotencyKey: "spot-execution-key-1",
      voidedAt: null,
      voidedByUserId: null,
      voidReason: null,
      createdAt: new Date()
    });
    await expect(
      actor.service.recordExecution(
        "payment-1",
        "finance-1",
        validExecutionInput({ paidAt: paidAt.toISOString() })
      )
    ).rejects.toThrow("幂等键已用于不同的实际付款事实");

    const otherPayment = executionHarness();
    otherPayment.tx.spotProcurementPaymentExecution.findUnique.mockResolvedValue({
      id: "execution-existing",
      paymentId: "payment-2",
      amountCents: 4_000n,
      paidAt,
      paymentMethod: "bank_transfer",
      executedByUserId: "finance-1",
      voucherFileId: "file-voucher",
      idempotencyKey: "spot-execution-key-1",
      voidedAt: null,
      voidedByUserId: null,
      voidReason: null,
      createdAt: new Date()
    });
    await expect(
      otherPayment.service.recordExecution(
        "payment-1",
        "finance-1",
        validExecutionInput({ paidAt: paidAt.toISOString() })
      )
    ).rejects.toThrow("幂等键已用于不同的实际付款事实");
  });

  it("rejects a voucher already bound to another active execution and reconciles paid ledger facts before writing", async () => {
    const duplicateVoucher = executionHarness();
    duplicateVoucher.tx.spotProcurementPaymentExecution.findFirst.mockResolvedValue(
      {
        id: "execution-other",
        paymentId: "payment-2",
        voucherFileId: "file-voucher"
      }
    );
    await expect(
      duplicateVoucher.service.recordExecution(
        "payment-1",
        "finance-1",
        validExecutionInput()
      )
    ).rejects.toThrow("该付款凭证已绑定其他有效实际付款记录");

    const mismatch = executionHarness({
      payment: approvedExecutionPayment({
        status: "partially_paid",
        paidAmountCents: 2_000n
      }),
      activeExecutions: [{ id: "old-execution", amountCents: 1_000n }]
    });
    await expect(
      mismatch.service.recordExecution(
        "payment-1",
        "finance-1",
        validExecutionInput()
      )
    ).rejects.toThrow(
      "付款累计已付与实际付款明细不一致，请联系财务核对"
    );
    expect(
      mismatch.tx.spotProcurementPaymentExecution.create
    ).not.toHaveBeenCalled();
  });

  it("rejects execution above the effective company amount after cancellation", async () => {
    const current = executionHarness({
      payment: approvedExecutionPayment({
        companyPaymentAmountCents: 10_000n,
        canceledCompanyPaymentAmountCents: 3_000n
      }),
      receipts: [10_000n]
    });

    await expect(
      current.service.recordExecution(
        "payment-1",
        "finance-1",
        validExecutionInput({ amountCents: "7001" })
      )
    ).rejects.toThrow(
      "实付金额超过剩余公司付款额度，当前最多可实付 ¥70.00"
    );
    expect(
      current.tx.spotProcurementPaymentExecution.create
    ).not.toHaveBeenCalled();
  });

  it("excludes supplier balance from project cash even when it is most of the settlement", async () => {
    const current = executionHarness({
      payment: approvedExecutionPayment({
        settlementAmountCents: 10_000n,
        supplierBalanceAmountCents: 9_000n,
        companyPaymentAmountCents: 1_000n
      }),
      receipts: [1_000n]
    });
    current.tx.spotProcurementPaymentExecution.create.mockResolvedValue({
      id: "execution-balance-separated",
      paymentId: "payment-1",
      amountCents: 1_000n,
      paidAt: new Date(),
      paymentMethod: "cash",
      executedByUserId: "finance-1",
      voucherFileId: "file-voucher",
      idempotencyKey: "balance-separated",
      voidedAt: null,
      voidedByUserId: null,
      voidReason: null,
      createdAt: new Date()
    });

    const result = await current.service.recordExecution(
      "payment-1",
      "finance-1",
      validExecutionInput({
        amountCents: "1000",
        paymentMethod: "cash",
        idempotencyKey: "balance-separated"
      })
    );

    expect(result.payment.status).toBe("paid");
    expect(
      current.tx.spotProcurementPayment.updateMany
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          paidAmountCents: 1_000n,
          status: "paid"
        }
      })
    );
  });

  it("fails before the transaction when password confirmation or file authorization fails", async () => {
    const password = executionHarness();
    password.auth.confirmPassword.mockRejectedValue(
      new ForbiddenException("当前密码不正确，请重新输入")
    );
    await expect(
      password.service.recordExecution(
        "payment-1",
        "finance-1",
        validExecutionInput()
      )
    ).rejects.toThrow("当前密码不正确，请重新输入");
    expect(password.prisma.$transaction).not.toHaveBeenCalled();

    const file = executionHarness();
    file.files.assertCanDownloadFileById.mockRejectedValue(
      new ForbiddenException("当前账号无权下载该资料")
    );
    await expect(
      file.service.recordExecution(
        "payment-1",
        "finance-1",
        validExecutionInput()
      )
    ).rejects.toThrow("当前账号无权下载该资料");
    expect(file.auth.confirmPassword).not.toHaveBeenCalled();
    expect(file.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rolls back execution and audit when the payment CAS loses a race", async () => {
    const current = executionHarness();
    current.tx.spotProcurementPayment.updateMany.mockResolvedValue({
      count: 0
    });

    await expect(
      current.service.recordExecution(
        "payment-1",
        "finance-1",
        validExecutionInput()
      )
    ).rejects.toThrow(
      "付款状态或已付金额已变化，请刷新后重试"
    );
    expect(
      current.tx.spotProcurementPaymentExecution.create
    ).toHaveBeenCalled();
    expect(current.audit.record).not.toHaveBeenCalled();
  });

  it("safely reads back an exact concurrent idempotent winner and distinguishes voucher uniqueness", async () => {
    const exact = executionHarness();
    const paidAt = new Date(
      validExecutionInput().paidAt
    );
    exact.prisma.$transaction.mockRejectedValueOnce({
      code: "P2002"
    });
    exact.prisma.spotProcurementPaymentExecution.findUnique.mockResolvedValue(
      {
        id: "execution-concurrent",
        paymentId: "payment-1",
        amountCents: 4_000n,
        paidAt,
        paymentMethod: "bank_transfer",
        executedByUserId: "finance-1",
        voucherFileId: "file-voucher",
        idempotencyKey: "spot-execution-key-1",
        voidedAt: null,
        voidedByUserId: null,
        voidReason: null,
        createdAt: new Date()
      }
    );
    exact.prisma.spotProcurementPayment.findUnique.mockResolvedValue({
      id: "payment-1",
      status: "partially_paid",
      paidAmountCents: 4_000n,
      companyPaymentAmountCents: 10_000n,
      canceledCompanyPaymentAmountCents: 0n
    });

    await expect(
      exact.service.recordExecution(
        "payment-1",
        "finance-1",
        validExecutionInput({ paidAt: paidAt.toISOString() })
      )
    ).resolves.toEqual(
      expect.objectContaining({
        execution: expect.objectContaining({
          id: "execution-concurrent"
        }),
        payment: expect.objectContaining({
          paidAmountCents: "4000"
        })
      })
    );

    const voucher = executionHarness();
    voucher.prisma.$transaction.mockRejectedValueOnce({
      code: "P2002"
    });
    voucher.prisma.spotProcurementPaymentExecution.findFirst.mockResolvedValue(
      { id: "execution-other" }
    );
    await expect(
      voucher.service.recordExecution(
        "payment-1",
        "finance-1",
        validExecutionInput()
      )
    ).rejects.toThrow(
      "该付款凭证已绑定其他有效实际付款记录"
    );

    const serializedRetry = executionHarness();
    serializedRetry.prisma.$transaction.mockRejectedValueOnce({
      code: "P2034"
    });
    serializedRetry.prisma.spotProcurementPaymentExecution.findUnique.mockResolvedValue(
      {
        id: "execution-serialized-winner",
        paymentId: "payment-1",
        amountCents: 4_000n,
        paidAt,
        paymentMethod: "bank_transfer",
        executedByUserId: "finance-1",
        voucherFileId: "file-voucher",
        idempotencyKey: "spot-execution-key-1",
        voidedAt: null,
        voidedByUserId: null,
        voidReason: null,
        createdAt: new Date()
      }
    );
    serializedRetry.prisma.spotProcurementPayment.findUnique.mockResolvedValue(
      {
        id: "payment-1",
        status: "partially_paid",
        paidAmountCents: 4_000n,
        companyPaymentAmountCents: 10_000n,
        canceledCompanyPaymentAmountCents: 0n
      }
    );
    await expect(
      serializedRetry.service.recordExecution(
        "payment-1",
        "finance-1",
        validExecutionInput({ paidAt: paidAt.toISOString() })
      )
    ).resolves.toEqual(
      expect.objectContaining({
        execution: expect.objectContaining({
          id: "execution-serialized-winner"
        })
      })
    );
  });

  it.each([
    ["P2003", "实际付款关联数据已变化，请刷新后重试"],
    ["P2025", "实际付款关联数据已变化，请刷新后重试"],
    ["P2034", "实际付款并发冲突，请刷新后重试"]
  ])(
    "maps actual execution Prisma %s to fixed Chinese errors",
    async (code, message) => {
      const current = executionHarness();
      current.prisma.$transaction.mockRejectedValueOnce({ code });

      await expect(
        current.service.recordExecution(
          "payment-1",
          "finance-1",
          validExecutionInput()
        )
      ).rejects.toThrow(message);
    }
  );

  it.each(["P2002", "P2003", "P2025", "P2034"])(
    "maps Prisma %s without exposing technical details",
    async (code) => {
      const { service, prisma } = harness();
      prisma.$transaction.mockRejectedValueOnce({ code });

      await expect(
        service.submit("payment-1", "material-1")
      ).rejects.toThrow(
        code === "P2034"
          ? "付款或供应商余额已变化，请刷新后重试"
          : "零星采购付款数据已变化，请刷新后重试"
      );
    }
  );

  it.each(["40001"])(
    "maps raw PostgreSQL P2010/%s to the fixed concurrency conflict",
    async (postgresCode) => {
      const { service, prisma } = harness();
      prisma.$transaction.mockRejectedValueOnce({
        code: "P2010",
        meta: {
          code: postgresCode,
          message: "concurrent transaction conflict"
        }
      });

      await expect(
        service.submit("payment-1", "material-1")
      ).rejects.toThrow(
        "付款或供应商余额已变化，请刷新后重试"
      );
    }
  );

  it.each(["40001"])(
    "maps actual-payment P2010/%s to the fixed execution concurrency conflict",
    async (postgresCode) => {
      const current = executionHarness();
      current.prisma.$transaction.mockRejectedValueOnce({
        code: "P2010",
        meta: {
          code: postgresCode,
          message: "concurrent transaction conflict"
        }
      });

      await expect(
        current.service.recordExecution(
          "payment-1",
          "finance-1",
          validExecutionInput()
        )
      ).rejects.toThrow(
        "实际付款并发冲突，请刷新后重试"
      );
    }
  );

  it("preserves explicit PostgreSQL deadlocks instead of mapping or retrying them", async () => {
    for (const deadlock of [
      {
        code: "P2010",
        meta: { code: "40P01", message: "deadlock detected" }
      },
      {
        code: "P2034",
        meta: { sqlstate: "40P01", message: "deadlock detected" }
      }
    ]) {
      const submit = harness();
      submit.prisma.$transaction.mockRejectedValueOnce(deadlock);
      await expect(
        submit.service.submit("payment-1", "material-1")
      ).rejects.toBe(deadlock);
      expect(submit.prisma.$transaction).toHaveBeenCalledTimes(1);

      const execution = executionHarness();
      execution.prisma.$transaction.mockRejectedValueOnce(deadlock);
      await expect(
        execution.service.recordExecution(
          "payment-1",
          "finance-1",
          validExecutionInput()
        )
      ).rejects.toBe(deadlock);
      expect(execution.prisma.$transaction).toHaveBeenCalledTimes(1);
    }
  });
});

describe("Spot procurement payment super_admin isolation and parallel expectedNodeIndex", () => {
  function batchParallelReviewHarness(options: {
    frozenNodes?: Array<Record<string, unknown>>;
    globalRoles?: string[];
    projectRoles?: string[];
    memberRoles?: string[];
    actorUserId?: string;
    paymentOverrides?: Record<string, unknown>;
  } = {}) {
    const current = harness();
    const actorUserId = options.actorUserId ?? "reviewer-1";
    const submitted = {
      ...draftPayment,
      status: "approval_pending",
      paymentPath: "supplier_direct",
      paymentMethod: "bank_transfer",
      paymentType: "company_direct",
      merchantNameSnapshot: "北京某某商贸",
      submittedAt: new Date("2026-07-20T02:00:00.000Z"),
      ...(options.paymentOverrides ?? {})
    };
    const legacyBatchParallelNodes = () => [
      { name: "物资部主管审批", mode: "any" as const, roleKeys: ["material_director" as const], protocolVersion: 1 as const, executionMode: "parallel" as const },
      { name: "综合部主管审批", mode: "any" as const, roleKeys: ["comprehensive_director" as const], protocolVersion: 1 as const, executionMode: "parallel" as const },
      { name: "项目经理审批", mode: "any" as const, roleKeys: ["project_manager" as const], protocolVersion: 1 as const, executionMode: "parallel" as const },
      { name: "财务主管审批", mode: "any" as const, roleKeys: ["finance_director" as const], protocolVersion: 1 as const, executionMode: "parallel" as const },
      { name: "董事长或总经理审批", mode: "any" as const, roleKeys: ["chairman" as const, "general_manager" as const], protocolVersion: 1 as const, executionMode: "parallel" as const }
    ];
    const frozenNodes =
      options.frozenNodes ??
      legacyBatchParallelNodes();
    current.tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([submitted])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 0,
          applicantUserId: "material-1",
          frozenNodes
        }
      ]);
    current.tx.user.findUnique.mockResolvedValue({
      id: actorUserId,
      name: "审批人",
      isActive: true
    });
    roles(current.tx, {
      global: options.globalRoles ?? [],
      project: options.projectRoles ?? [],
      member: options.memberRoles ?? []
    });
    return { ...current, submitted, frozenNodes, actorUserId };
  }

  it("pins parallel review to the requested expectedNodeIndex when actor holds multiple parallel nodes", async () => {
    const current = batchParallelReviewHarness({
      globalRoles: ["comprehensive_director"],
      projectRoles: ["project_manager"]
    });
    queueActivePaymentApprovalSignature(current.tx.$queryRaw, current.actorUserId);

    await current.service.review("payment-1", current.actorUserId, {
      decision: "approve",
      expectedNodeIndex: 2
    });

    expect(current.tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        approvedRoleKey: "project_manager",
        metadata: expect.objectContaining({
          parallel: true,
          nodeIndex: 2,
          nodeName: "项目经理审批"
        })
      })
    });
    expect(current.tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-1" },
      data: expect.objectContaining({
        status: "approval_pending",
        frozenNodes: expect.arrayContaining([
          expect.objectContaining({
            name: "综合部主管审批",
            roleKeys: ["comprehensive_director"]
          }),
          expect.objectContaining({
            name: "项目经理审批",
            approvedRoleKeys: ["project_manager"]
          })
        ])
      })
    });
    const savedNodes = (
      current.tx.approvalInstance.update.mock.calls[0]?.[0] as {
        data: { frozenNodes: Array<{ approvedRoleKeys?: string[] }> };
      }
    ).data.frozenNodes;
    expect(savedNodes[1]?.approvedRoleKeys).toBeUndefined();
  });

  it("rejects stale or out-of-range expectedNodeIndex in parallel review without falling back to another owned node", async () => {
    const staleNodes = [
      { name: "物资部主管审批", mode: "any" as const, roleKeys: ["material_director" as const], protocolVersion: 1 as const, executionMode: "parallel" as const },
      { name: "综合部主管审批", mode: "any" as const, roleKeys: ["comprehensive_director" as const], protocolVersion: 1 as const, executionMode: "parallel" as const, approvedRoleKeys: ["comprehensive_director" as const] },
      { name: "项目经理审批", mode: "any" as const, roleKeys: ["project_manager" as const], protocolVersion: 1 as const, executionMode: "parallel" as const },
      { name: "财务主管审批", mode: "any" as const, roleKeys: ["finance_director" as const], protocolVersion: 1 as const, executionMode: "parallel" as const },
      { name: "董事长或总经理审批", mode: "any" as const, roleKeys: ["chairman" as const, "general_manager" as const], protocolVersion: 1 as const, executionMode: "parallel" as const }
    ];
    const stale = batchParallelReviewHarness({
      frozenNodes: staleNodes,
      globalRoles: ["comprehensive_director"],
      projectRoles: ["project_manager"]
    });

    await expect(
      stale.service.review("payment-1", stale.actorUserId, {
        decision: "approve",
        expectedNodeIndex: 1
      })
    ).rejects.toEqual(
      new ConflictException("该审批职责已处理或坐标已变化，请刷新页面后重试")
    );
    expectNoPaymentReviewWrites(stale);

    const outOfRange = batchParallelReviewHarness({
      globalRoles: ["comprehensive_director"],
      projectRoles: ["project_manager"]
    });

    await expect(
      outOfRange.service.review("payment-1", outOfRange.actorUserId, {
        decision: "return_to_applicant",
        comment: "金额需要核对",
        expectedNodeIndex: 99
      })
    ).rejects.toEqual(
      new ConflictException("该审批职责已处理或坐标已变化，请刷新页面后重试")
    );
    expectNoPaymentReviewWrites(outOfRange);
  });

  it("rejects mismatched-role expectedNodeIndex in parallel review without falling back to an owned active node", async () => {
    const mismatch = batchParallelReviewHarness({
      projectRoles: ["project_manager"]
    });

    await expect(
      mismatch.service.review("payment-1", mismatch.actorUserId, {
        decision: "approve",
        expectedNodeIndex: 3
      })
    ).rejects.toEqual(
      new ForbiddenException("当前用户不是本付款并联审批节点的有效审批人")
    );
    expectNoPaymentReviewWrites(mismatch);

    const mismatchReturn = batchParallelReviewHarness({
      projectRoles: ["project_manager"]
    });

    await expect(
      mismatchReturn.service.review("payment-1", mismatchReturn.actorUserId, {
        decision: "return_to_applicant",
        comment: "请重填",
        expectedNodeIndex: 3
      })
    ).rejects.toEqual(
      new ForbiddenException("当前用户不是本付款并联审批节点的有效审批人")
    );
    expectNoPaymentReviewWrites(mismatchReturn);
  });

  it("rejects wrong expectedNodeIndex on legacySerialCutover and sequential payment reviews", async () => {
    const cutover = harness();
    const cutoverNodes = paymentApprovalNodes().map((node, index) => ({
      ...node,
      ...(index === 0 ? { approvedRoleKeys: ["material_director"] } : {}),
      protocolVersion: 1,
      executionMode: "parallel",
      legacySerialCutover: true
    }));
    cutover.tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([{ ...draftPayment, status: "approval_pending" }])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 1,
          applicantUserId: "material-1",
          frozenNodes: cutoverNodes
        }
      ]);
    role(cutover.tx, "finance_director");

    await expect(
      cutover.service.review("payment-1", "finance-1", {
        decision: "approve",
        expectedNodeIndex: 1
      })
    ).rejects.toEqual(
      new ForbiddenException("当前用户不是本付款审批节点处理人")
    );
    expectNoPaymentReviewWrites(cutover);

    const seqWrongNode = realPaymentReviewHarness();
    await expect(
      seqWrongNode.service.review("payment-1", "project-manager-1", {
        decision: "approve",
        expectedNodeIndex: 2
      })
    ).rejects.toEqual(
      new ConflictException("该审批职责已处理或坐标已变化，请刷新页面后重试")
    );
    expectNoPaymentReviewWrites(seqWrongNode);
  });

  it("blocks dual-role super_admin from sequential and batch parallel payment reviews", async () => {
    const parallelDual = batchParallelReviewHarness({
      actorUserId: "dual-admin-1",
      globalRoles: ["super_admin", "comprehensive_director"],
      projectRoles: ["project_manager"]
    });

    await expect(
      parallelDual.service.review("payment-1", "dual-admin-1", {
        decision: "approve",
        expectedNodeIndex: 0
      })
    ).rejects.toEqual(
      new ForbiddenException("技术管理员不能办理零星采购付款业务")
    );
    expectNoPaymentReviewWrites(parallelDual);

    const seqDual = realPaymentReviewHarness();
    seqDual.tx.userPosition.findMany.mockReset();
    roles(seqDual.tx, {
      global: ["super_admin"],
      project: ["project_manager"]
    });

    await expect(
      seqDual.service.review("payment-1", "dual-admin-1", {
        decision: "approve"
      })
    ).rejects.toEqual(
      new ForbiddenException("技术管理员不能办理零星采购付款业务")
    );
    expectNoPaymentReviewWrites(seqDual);
  });

  it("blocks dual-role super_admin from recording company or public_cash actual payment executions", async () => {
    const companyDual = executionHarness({
      globalRoles: ["super_admin", "finance_staff"],
      projectRoles: ["finance_staff"]
    });

    await expect(
      companyDual.service.recordExecution(
        "payment-1",
        "dual-finance-1",
        validExecutionInput()
      )
    ).rejects.toEqual(
      new ForbiddenException("技术管理员不能登记零星采购实际付款")
    );
    expect(
      companyDual.tx.spotProcurementPaymentExecution.create
    ).not.toHaveBeenCalled();

    const publicCashDual = executionHarness({
      payment: approvedExecutionPayment({
        paymentType: "public_cash",
        payerAccountKind: "public_cash",
        payerCompanyEntityId: null,
        originalDebtorCompanyId: null
      }),
      globalRoles: ["super_admin", "comprehensive_director"],
      projectRoles: ["comprehensive_director"]
    });
    publicCashDual.tx.$queryRaw.mockReset();
    publicCashDual.tx.$queryRaw
      .mockResolvedValueOnce([{ id: "fund-public-cash" }])
      .mockResolvedValueOnce([{ ...version, requestProtocolVersion: 2 }])
      .mockResolvedValueOnce([
        approvedExecutionPayment({
          paymentType: "public_cash",
          payerAccountKind: "public_cash",
          payerCompanyEntityId: null,
          originalDebtorCompanyId: null
        })
      ])
      .mockResolvedValueOnce([]);
    publicCashDual.tx.userPosition.findMany.mockReset();
    publicCashDual.tx.userPosition.findMany.mockImplementation(
      ({ where }: { where: { projectId: string | null } }) =>
        Promise.resolve(
          where.projectId === null
            ? [
                { positionId: "position-global-super_admin", projectId: null },
                {
                  positionId: "position-global-comprehensive_director",
                  projectId: null
                }
              ]
            : [
                {
                  positionId: "position-project-comprehensive_director",
                  projectId: "project-1"
                }
              ]
        )
    );
    const allPositions = [
      { id: "position-global-super_admin", key: "super_admin" },
      {
        id: "position-global-comprehensive_director",
        key: "comprehensive_director"
      },
      {
        id: "position-project-comprehensive_director",
        key: "comprehensive_director"
      }
    ];
    publicCashDual.tx.position.findMany.mockImplementation(
      ({ where }: { where?: { id?: { in?: string[] } } } = {}) =>
        Promise.resolve(
          where?.id?.in
            ? allPositions.filter((pos) => where.id!.in!.includes(pos.id))
            : allPositions
        )
    );

    await expect(
      publicCashDual.service.recordExecution(
        "payment-1",
        "dual-comp-1",
        validExecutionInput({
          registeredFunding: {
            scopeKey: "public_cash",
            expectedRegistrationId: "reg-1",
            openingTreatment: "not_included",
            sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "4000" }]
          }
        })
      )
    ).rejects.toThrow(ForbiddenException);
    expect(
      publicCashDual.tx.spotProcurementPaymentExecution.create
    ).not.toHaveBeenCalled();
  });

  it("blocks dual-role super_admin from createDirectPayment, updateDraft, submit, updatePayer, withdrawApproval, and non-draft voidPayment", async () => {
    const directDual = harness();
    directDual.tx.$queryRaw.mockResolvedValueOnce([version]);
    (directDual.tx as { spotProcurement: Record<string, jest.Mock> }).spotProcurement = {
      ...directDual.tx.spotProcurement,
      findUnique: jest.fn().mockResolvedValue({
        id: "procurement-1",
        projectId: "project-1",
        applicantUserId: "dual-material-1",
        handlerUserId: "dual-material-1",
        status: "approved_in_progress",
        code: "LXCG-001"
      })
    };
    roles(directDual.tx, {
      global: ["super_admin"],
      project: ["material_director"]
    });
    await expect(
      directDual.service.createDirectPayment("procurement-1", "dual-material-1", {
        requestedAmountCents: "5000",
        merchantName: "测试商贸",
        paymentType: "company_direct",
        paymentMethods: ["bank_transfer"],
        channels: [
          {
            channelType: "bank_transfer",
            accountName: "测试商贸",
            bankName: "建行",
            accountNumber: "622200001",
            isPrimary: true
          }
        ],
        payerAccountKind: "company",
        payerCompanyEntityId: "company-1"
      })
    ).rejects.toEqual(
      new ForbiddenException("技术管理员不能办理零星采购付款业务")
    );
    expect(directDual.tx.spotProcurementPayment.create).not.toHaveBeenCalled();

    const legacyDraftDual = harness();
    legacyDraftDual.tx.$queryRaw
      .mockResolvedValueOnce([{ ...version, handlerUserId: "dual-material-1" }])
      .mockResolvedValueOnce([{ ...draftPayment, handlerUserId: "dual-material-1" }]);
    roles(legacyDraftDual.tx, {
      global: ["super_admin"],
      project: ["material_staff"]
    });
    await expect(
      legacyDraftDual.service.updateDraft(
        "payment-1",
        "dual-material-1",
        validDraftInput()
      )
    ).rejects.toEqual(
      new ForbiddenException("技术管理员不能办理零星采购付款业务")
    );
    expect(legacyDraftDual.tx.spotProcurementPayment.update).not.toHaveBeenCalled();

    const realDraftDual = harness();
    realDraftDual.tx.spotProcurementPayment.findUnique.mockResolvedValue({
      ...draftPayment,
      handlerUserId: "dual-material-1",
      paymentType: "company_direct"
    });
    roles(realDraftDual.tx, {
      global: ["super_admin"],
      project: ["material_staff"]
    });
    await expect(
      realDraftDual.service.updateDraft("payment-1", "dual-material-1", {
        paymentType: "company_direct"
      })
    ).rejects.toEqual(
      new ForbiddenException("技术管理员不能办理零星采购付款业务")
    );
    expect(realDraftDual.tx.spotProcurementPayment.update).not.toHaveBeenCalled();

    const legacySubmitDual = harness();
    legacySubmitDual.prisma.spotProcurementPayment.findUnique.mockResolvedValue({
      paymentType: null,
      merchantNameSnapshot: null
    });
    legacySubmitDual.tx.$queryRaw
      .mockResolvedValueOnce([{ ...version, handlerUserId: "dual-material-1" }])
      .mockResolvedValueOnce([{ ...draftPayment, handlerUserId: "dual-material-1" }]);
    roles(legacySubmitDual.tx, {
      global: ["super_admin"],
      project: ["material_staff"]
    });
    await expect(
      legacySubmitDual.service.submit("payment-1", "dual-material-1")
    ).rejects.toEqual(
      new ForbiddenException("技术管理员不能办理零星采购付款业务")
    );
    expect(legacySubmitDual.tx.approvalInstance.create).not.toHaveBeenCalled();

    const realSubmitDual = harness();
    realSubmitDual.prisma.spotProcurementPayment.findUnique.mockResolvedValue({
      paymentType: "company_direct",
      merchantNameSnapshot: "测试商贸"
    });
    realSubmitDual.tx.$queryRaw.mockResolvedValueOnce([version]);
    realSubmitDual.tx.spotProcurementPayment.findUnique.mockResolvedValue({
      ...draftPayment,
      handlerUserId: "dual-material-1",
      paymentType: "company_direct"
    });
    roles(realSubmitDual.tx, {
      global: ["super_admin"],
      project: ["material_director"]
    });
    await expect(
      realSubmitDual.service.submit("payment-1", "dual-material-1")
    ).rejects.toEqual(
      new ForbiddenException("技术管理员不能办理零星采购付款业务")
    );
    expect(realSubmitDual.tx.approvalInstance.create).not.toHaveBeenCalled();

    const payerDual = harness();
    payerDual.tx.$queryRaw.mockResolvedValueOnce([
      { ...draftPayment, status: "approval_pending", paymentType: "company_direct" }
    ]);
    payerDual.tx.spotProcurementPaymentExecution.findFirst.mockResolvedValue(null);
    roles(payerDual.tx, {
      global: ["super_admin", "finance_director"]
    });
    await expect(
      payerDual.service.updatePayer("payment-1", "dual-finance-1", {
        payerAccountKind: "company",
        companyEntityId: "company-1"
      })
    ).rejects.toEqual(
      new ForbiddenException("技术管理员不能办理零星采购付款业务")
    );
    expect(payerDual.tx.spotProcurementPayment.update).not.toHaveBeenCalled();

    const withdrawDual = harness();
    withdrawDual.tx.$queryRaw
      .mockResolvedValueOnce([
        { ...version, handlerUserId: "dual-material-1" }
      ])
      .mockResolvedValueOnce([
        {
          ...draftPayment,
          status: "approval_pending",
          handlerUserId: "dual-material-1"
        }
      ])
      .mockResolvedValueOnce([
        {
          id: "approval-1",
          status: "approval_pending",
          currentNodeIndex: 0,
          applicantUserId: "dual-material-1",
          frozenNodes: paymentApprovalNodes()
        }
      ]);
    roles(withdrawDual.tx, {
      global: ["super_admin"],
      project: ["material_staff"]
    });
    await expect(
      withdrawDual.service.withdrawApproval("payment-1", "dual-material-1")
    ).rejects.toEqual(
      new ForbiddenException("技术管理员不能办理零星采购付款业务")
    );
    expect(withdrawDual.tx.approvalInstance.update).not.toHaveBeenCalled();

    const voidPendingDual = harness();
    voidPendingDual.tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([
        { ...draftPayment, status: "approval_pending", submittedAt: new Date() }
      ]);
    roles(voidPendingDual.tx, {
      global: ["super_admin", "finance_director"],
      project: ["project_manager"]
    });
    await expect(
      voidPendingDual.service.voidPayment(
        "payment-1",
        "dual-finance-1",
        "越权作废审批中付款"
      )
    ).rejects.toEqual(
      new ForbiddenException("技术管理员仅允许清理未提交付款草稿")
    );
    expect(
      voidPendingDual.tx.spotProcurementPayment.updateMany
    ).not.toHaveBeenCalled();

    const voidDraftCleanup = harness();
    voidDraftCleanup.tx.$queryRaw
      .mockResolvedValueOnce([version])
      .mockResolvedValueOnce([{ ...draftPayment, status: "draft" }]);
    role(voidDraftCleanup.tx, "super_admin");
    voidDraftCleanup.tx.spotProcurementPayment.updateMany.mockResolvedValue({
      count: 1
    });
    const cleaned = await voidDraftCleanup.service.voidPayment(
      "payment-1",
      "super-admin-1",
      "清理历史草稿"
    );
    expect(cleaned.status).toBe("voided");
  });

  it("checks payment status, role authorization, and replay before bcrypt on recordExecution", async () => {
    const authWithCrypto = {
      preparePasswordConfirmation: jest.fn(),
      assertConfirmedPasswordInTransaction: jest.fn(),
      confirmPassword: jest.fn()
    };
    const prisma = {
      spotProcurementPayment: {
        findUnique: jest.fn().mockResolvedValue({ id: "payment-1", projectId: "project-1", status: "approved_pending_payment" })
      },
      spotProcurementPaymentExecution: { findUnique: jest.fn().mockResolvedValue(null) },
      user: { findUnique: jest.fn().mockResolvedValue({ id: "stranger-1", isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn()
    };
    const service = new SpotProcurementPaymentService(
      prisma as never,
      { record: jest.fn() } as never,
      { assertEnabled: jest.fn() } as never,
      {} as never,
      authWithCrypto as never,
      { assertCanDownloadFileById: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
      {} as never,
      {} as never
    );

    await expect(
      service.recordExecution("payment-1", "stranger-1", {
        amountCents: "100",
        paidAt: new Date(Date.now() - 60_000).toISOString(),
        paymentMethod: "bank_transfer",
        voucherFileIds: ["file-1"],
        idempotencyKey: "idem-stranger-1",
        confirmationPassword: "wrong"
      } as never)
    ).rejects.toThrow(ForbiddenException);
    expect(authWithCrypto.preparePasswordConfirmation).not.toHaveBeenCalled();
    expect(authWithCrypto.confirmPassword).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("appends SPOT_PROCUREMENT_PAYMENT_APPROVAL_SOURCE_TYPE confirmed cost on serial final approval of non-batch direct_v2 payment", async () => {
    const current = harness();
    const operatingSources = {
      appendConfirmedSourceIfEnabledInTransaction: jest
        .fn()
        .mockResolvedValue({ id: "fact-spot-pay-1" })
    };
    const actualBatches = {
      assertSpotPaymentCommitInTransaction: jest.fn().mockResolvedValue(undefined),
      confirmCostForSpotPaymentInTransaction: jest.fn().mockResolvedValue(undefined)
    };
    Reflect.set(current.service, "operatingSources", operatingSources);
    Reflect.set(current.service, "actualBatches", actualBatches);

    const serialNodes = paymentApprovalNodes().map((node, index, arr) =>
      index < arr.length - 1
        ? { ...node, approvedRoleKeys: [node.roleKeys[0]!] }
        : { ...node }
    );
    const finalNodeIndex = serialNodes.length - 1;
    const directV2Payment = {
      ...draftPayment,
      status: "approval_pending",
      draftOrigin: "direct_v2",
      actualPurchaseBatchId: null,
      paymentType: "company_direct",
      approvalAmountCents: 10_000n,
      submittedAt: new Date("2026-12-23T08:00:00.000Z")
    };
    current.tx.$queryRaw
      .mockResolvedValueOnce([{ ...version, requestProtocolVersion: 2 }])
      .mockResolvedValueOnce([directV2Payment])
      .mockResolvedValueOnce([
        {
          id: "approval-serial-1",
          status: "approval_pending",
          currentNodeIndex: finalNodeIndex,
          applicantUserId: "material-1",
          frozenNodes: serialNodes
        }
      ])
      .mockResolvedValueOnce([{ id: "gm-1", isActive: true, name: "总经理" }])
      .mockResolvedValueOnce([
        { id: "sig-ver-1", fileId: "sig-file-1", contentSha256: "a".repeat(64) }
      ])
      .mockResolvedValueOnce([
        { id: "sig-file-1", contentSha256: "a".repeat(64), storageStatus: "active" }
      ]);
    roles(current.tx, { global: ["general_manager"], project: [] });
    current.tx.user.findUnique.mockResolvedValue({
      id: "gm-1",
      name: "总经理",
      isActive: true,
      handwrittenSignatureFileId: "sig-gm-1"
    });
    current.tx.spotProcurementPayment.update.mockResolvedValue({
      ...directV2Payment,
      status: "approved_pending_payment",
      approvedAt: new Date("2026-12-24T08:00:00.000Z")
    });

    const result = await current.service.review("payment-1", "gm-1", {
      decision: "approve",
      comment: "同意串联终审"
    });

    expect(result.status).toBe("approved_pending_payment");
    expect(
      operatingSources.appendConfirmedSourceIfEnabledInTransaction
    ).toHaveBeenCalledTimes(1);
    expect(
      operatingSources.appendConfirmedSourceIfEnabledInTransaction
    ).toHaveBeenCalledWith(
      current.tx,
      {
        projectId: "project-1",
        sourceType: SPOT_PROCUREMENT_PAYMENT_APPROVAL_SOURCE_TYPE,
        sourceBusinessId: "payment-1"
      },
      "gm-1"
    );
    expect(
      actualBatches.confirmCostForSpotPaymentInTransaction
    ).not.toHaveBeenCalled();
  });

  it("uses actualBatches cost confirmation instead of direct_v2 approval source on serial final approval of batch-linked payment", async () => {
    const current = harness();
    const operatingSources = {
      appendConfirmedSourceIfEnabledInTransaction: jest
        .fn()
        .mockResolvedValue({ id: "fact-should-not-call" })
    };
    const actualBatches = {
      assertSpotPaymentCommitInTransaction: jest.fn().mockResolvedValue(undefined),
      confirmCostForSpotPaymentInTransaction: jest.fn().mockResolvedValue(undefined)
    };
    Reflect.set(current.service, "operatingSources", operatingSources);
    Reflect.set(current.service, "actualBatches", actualBatches);

    const serialNodes = paymentApprovalNodes().map((node, index, arr) =>
      index < arr.length - 1
        ? { ...node, approvedRoleKeys: [node.roleKeys[0]!] }
        : { ...node }
    );
    const finalNodeIndex = serialNodes.length - 1;
    const batchPayment = {
      ...draftPayment,
      status: "approval_pending",
      draftOrigin: "direct_v2",
      actualPurchaseBatchId: "batch-1",
      paymentType: "company_direct",
      approvalAmountCents: 10_000n,
      submittedAt: new Date("2026-12-23T08:00:00.000Z")
    };
    current.tx.$queryRaw
      .mockResolvedValueOnce([{ ...version, requestProtocolVersion: 2 }])
      .mockResolvedValueOnce([batchPayment])
      .mockResolvedValueOnce([
        {
          id: "approval-serial-2",
          status: "approval_pending",
          currentNodeIndex: finalNodeIndex,
          applicantUserId: "material-1",
          frozenNodes: serialNodes
        }
      ])
      .mockResolvedValueOnce([{ id: "gm-1", isActive: true, name: "总经理" }])
      .mockResolvedValueOnce([
        { id: "sig-ver-2", fileId: "sig-file-2", contentSha256: "b".repeat(64) }
      ])
      .mockResolvedValueOnce([
        { id: "sig-file-2", contentSha256: "b".repeat(64), storageStatus: "active" }
      ]);
    roles(current.tx, { global: ["general_manager"], project: [] });
    current.tx.user.findUnique.mockResolvedValue({
      id: "gm-1",
      name: "总经理",
      isActive: true,
      handwrittenSignatureFileId: "sig-gm-1"
    });
    current.tx.spotProcurementPayment.update.mockResolvedValue({
      ...batchPayment,
      status: "approved_pending_payment",
      approvedAt: new Date("2026-12-24T08:00:00.000Z")
    });

    await current.service.review("payment-1", "gm-1", {
      decision: "approve",
      comment: "批次付款终审"
    });

    expect(
      actualBatches.confirmCostForSpotPaymentInTransaction
    ).toHaveBeenCalledWith(current.tx, "payment-1", "gm-1", expect.any(Date));
    expect(
      operatingSources.appendConfirmedSourceIfEnabledInTransaction
    ).not.toHaveBeenCalled();
  });
});
