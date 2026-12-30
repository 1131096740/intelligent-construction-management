import path from "node:path";
import {
  devices,
  expect,
  test,
  webkit,
  type Locator,
  type Page,
  type TestInfo
} from "@playwright/test";
import { expectNoDocumentHorizontalOverflow } from "./helpers/responsive-assertions";
import { expectApprovalProgressLoaded, mockApprovalProgress } from "./helpers/approval-progress-mocks";

interface PaymentReviewRequest {
  paymentId: string;
  method: string;
  body?: Record<string, unknown>;
}

interface PaymentExecutionRequestCapture {
  order: string[];
  uploadIdempotencyKeys: string[];
  executionBodies: Array<Record<string, unknown>>;
}

function paymentApprovalDetail(
  paymentId: string,
  decision: "approve" | "reject"
) {
  const expectedPaymentUpdatedAt = "2026-07-31T07:00:00.000Z";
  const expectedApprovalUpdatedAt = "2026-07-31T07:05:00.000Z";
  const code =
    decision === "approve" ? "FK-P0-APPROVE" : "FK-P0-REJECT";
  return {
    id: paymentId,
    title:
      decision === "approve"
        ? "桌面付款审批验收"
        : "移动付款驳回验收",
    lifecycleKind: "formal_record",
    ledgerView: "formal_ledger",
    lifecycleUpdatedAt: expectedPaymentUpdatedAt,
    canAdjustApprovedAmount: true,
    reviewApprovalContext: {
      expectedPaymentUpdatedAt,
      expectedApprovalInstanceId: `approval-${paymentId}`,
      expectedNodeIndex: 1,
      expectedApprovalUpdatedAt
    },
    blockedReasons: [],
    meta: [
      { label: "审批状态", value: "审批中", tone: "warning" },
      { label: "实付状态", value: "未付款", tone: "default" },
      { label: "责任部门", value: "财务部" },
      {
        label: "下一步动作",
        value: "董事长/总经理或签",
        tone: "primary"
      }
    ],
    baseInfo: [
      { label: "付款编号", value: code },
      { label: "申请金额", value: "¥12,345.67" },
      { label: "项目", value: "P0 浏览器验收项目" }
    ],
    businessEntryHistory: [{
      sceneKey: "payment_request",
      target: { projectId: "project-1", entityType: "payment_request", entityId: paymentId },
      revision: 1, definitionVersion: 1, frozenAt: "2026-07-31T07:00:00.000Z",
      definition: {
        key: "payment_request", entityType: "payment_request", version: 1, name: "付款申请", description: "提交时冻结。", rules: [],
        fields: [{
          key: "code", label: "付款编号", type: "text", order: 1, scope: "header", description: "付款编号", example: "",
          unit: "", precision: 0, required: true, permissions: { view: ["contract_staff"], edit: ["contract_staff"] },
          bulk: { enabled: false, strategy: "replace" }, excel: { column: "付款编号", paste: "single", errorLocation: "cell" },
          display: { formHint: "付款编号", gridColumn: "付款编号", mobilePriority: 1, readonlyText: "付款编号" }
        }]
      },
      values: { code }
    }],
    approvalSteps: [],
    executionSteps: [],
    executionAllocations: [],
    executionCoverages: [],
    evidenceFiles: [],
    approvalTimeline: [],
    availableActions: [
      {
        key: "review_approval",
        label: "办理付款审批",
        kind: "primary",
        enabled: true,
        disabledReason: null,
        requiredRoles: ["chairman", "general_manager"],
        requiresSelfReviewConfirmation: false
      }
    ],
    primaryAction: "review_approval",
    disabledReasons: [],
    traceRules: [
      "审批通过仅进入已批待付，实际付款仍由财务或出纳另行登记。"
    ],
    executionBlockMessage:
      "本次浏览器验证不登记实际付款。",
    chainLinks: [{ label: "关联结算", to: "/settlements/JS-445" }]
  };
}

async function mockPaymentDetailReaders(page: Page) {
  await page.route((url) => url.pathname === "/api/me/notifications", route =>
    route.fulfill({ json: { unreadCount: 0, items: [] } }));
  await page.route("**/api/projects", route =>
    route.fulfill({ json: [{ id: "project-1", code: "P001", name: "科技园项目" }] }));
  await page.route("**/api/projects/*/operating-profile", route =>
    route.fulfill({
      json: {
        projectId: "project-1",
        contractingMode: "external_construction_enterprise",
        constructionEnterprise: null,
        generalContractor: null,
        participatingCompanies: []
      }
    }));
  await page.route("**/api/company-entities", route =>
    route.fulfill({ json: [{ id: "company-1", name: "测试公司账户" }] }));
  await page.route("**/api/approval-forms/payment_request/*/capability", route =>
    route.fulfill({ json: { available: false } }));
  await page.route("**/api/approval-insights/risk-summary*", route => {
    const query = new URL(route.request().url()).searchParams;
    const businessType = query.get("businessType") ?? "payment_request";
    const businessId = query.get("businessId") ?? "payment-1";
    return route.fulfill({
      json: {
        businessType,
        businessId,
        businessCode: businessId,
        title: "付款审批风控摘要",
        projectName: "科技园项目",
        amountCents: "1234567",
        amountLabel: "申请金额",
        metrics: [],
        progress: null,
        completeness: {
          archiveStatus: "not_required",
          archiveLabel: "无需归档",
          invoiceStatus: "not_required",
          invoiceLabel: "无需发票"
        },
        counterparty: null,
        riskFlags: [],
        overallRiskLevel: "clear",
        duplicateRadar: {
          hasDuplicates: false,
          fileHashMatches: [],
          nearDuplicateMatches: []
        }
      }
    });
  });
  await page.route("**/api/payments/*/approval/duty-sms", route =>
    route.fulfill({ json: { notice: null } }));
  await page.route("**/api/payment-executions/*/duty-sms", route =>
    route.fulfill({ json: { notice: null } }));
  await page.route("**/api/payment-financial/payments/*/refunds/capability", route =>
    route.fulfill({
      json: {
        paymentId: "payment-1",
        code: "FK-P0",
        status: "approved_pending_payment",
        approvedAmountCents: "5000000",
        paidAmountCents: "0",
        refundedCents: "0",
        netPaidCents: "0",
        canRefund: false,
        canCorrect: false,
        canConfirmCorrection: false,
        canRejectCorrection: false,
        executions: [],
        refundAccounts: [],
        refunds: [],
        roles: []
      }
    }));
  await page.route("**/api/payment-financial/payments/*/corrections", route =>
    route.fulfill({ json: { paymentId: "payment-1", items: [] } }));
  await page.route("**/api/payments/*/outbound-loan-offset-options", route =>
    route.fulfill({
      json: {
        paymentRequestId: "payment-1",
        code: "FK-P0",
        projectId: "project-1",
        debtorCompanyEntityId: "company-1",
        debtorCompanyName: "测试公司账户",
        remainingPayableCents: "5000000",
        contractCounterparty: {
          name: "城建物资公司",
          normalizedName: "城建物资公司",
          businessPartyId: null
        },
        canReadCrossPartyBorrowers: false,
        canConfirmCrossPartyOffset: false,
        samePartyMatches: [],
        crossPartyCandidates: [],
        candidates: []
      }
    }));
  await page.route("**/api/user-form-drafts*", route =>
    route.fulfill({ json: { items: [], draft: null } }));
  await page.route("**/api/approval-insights/duplicate-radar*", route =>
    route.fulfill({
      json: {
        hasDuplicates: false,
        fileHashMatches: [],
        nearDuplicateMatches: []
      }
    }));
}

async function mockPaymentApprovalShell(page: Page, role = "general_manager") {
  await mockPaymentDetailReaders(page);
  await page.route("**/api/auth/login", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        user: {
          id: `payment-${role}-e2e-user`,
          name: "付款审批验收用户",
          phone: "13900000000",
          mustChangePassword: false,
          roleKeys: [role],
          globalRoleKeys: [role]
        },
        tokens: {
          accessToken: "payment-approval-e2e-access-token",
          refreshToken: "payment-approval-e2e-refresh-token",
          expiresIn: 900
        }
      })
    })
  );
  await page.route((url) => url.pathname === "/api/me/work-items", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        generatedAt: "2026-07-31T07:00:00.000Z",
        visibleProjectCount: 1,
        queues: { pending: [], blocked: [], started: [] },
        approvalCenter: {
          pendingApproval: [],
          startedByMe: [],
          handledByMe: [],
          delegatedToMe: [],
          overdueReminder: []
        }
      })
    })
  );
  await page.route(
    "**/api/approval-delegations/user-options",
    (route) =>
      route.fulfill({
        contentType: "application/json",
        body: "[]"
      })
  );
}

function paymentExecutionDetail(
  paymentId: string,
  options: { recorded?: boolean; voucherAttached?: boolean } = {}
) {
  const expectedPaymentUpdatedAt =
    "2026-07-31T08:00:00.000Z";
  const recorded = Boolean(options.recorded);
  const voucherAttached = Boolean(options.voucherAttached);
  return {
    id: paymentId,
    paymentId,
    title: "实际付款登记浏览器验收",
    lifecycleKind: "formal_record",
    ledgerView: "formal_ledger",
    lifecycleUpdatedAt: expectedPaymentUpdatedAt,
    reviewApprovalContext: null,
    executionContext: { expectedPaymentUpdatedAt },
    registeredExecutionCapability: {
      supportedDomain: true,
      allowedActor: true,
      workflowReady: true,
      blockedReason: null
    },
    blockedReasons: [],
    meta: [
      { label: "审批状态", value: recorded ? "已付清" : "已批待付", tone: "success" },
      { label: "实付状态", value: recorded ? "已付清" : "未付款", tone: recorded ? "success" : "warning" },
      { label: "责任部门", value: "财务部" },
      { label: "下一步动作", value: recorded ? "已完成实付" : "登记实际付款", tone: "primary" }
    ],
    baseInfo: [
      { label: "付款编号", value: paymentId },
      { label: "申请金额", value: "¥50,000.00" },
      { label: "批准金额", value: "¥50,000.00" },
      { label: "已实付金额", value: recorded ? "¥50,000.00" : "¥0.00" },
      { label: "项目", value: "实际付款 P0 项目" }
    ],
    businessEntryHistory: [{
      sceneKey: "payment_request",
      target: { projectId: "project-1", entityType: "payment_request", entityId: paymentId },
      revision: 1, definitionVersion: 1, frozenAt: "2026-07-31T07:00:00.000Z",
      definition: {
        key: "payment_request", entityType: "payment_request", version: 1,
        name: "付款申请", description: "申请创建冻结。", rules: [],
        fields: [{
          key: "code", label: "付款编号", type: "text", order: 1, scope: "header",
          description: "付款编号", example: "", unit: "", precision: 0, required: true,
          permissions: { view: ["contract_staff"], edit: ["contract_staff"] },
          bulk: { enabled: false, strategy: "replace" },
          excel: { column: "付款编号", paste: "single", errorLocation: "cell" },
          display: { formHint: "付款编号", gridColumn: "付款编号", mobilePriority: 1, readonlyText: "创建冻结" }
        }]
      },
      values: { code: paymentId }
    }],
    approvalSteps: [],
    executionSteps: [],
    executionAllocations: [],
    executionCoverages: recorded
      ? [{
          id: "execution-p0",
          executionCode: paymentId,
          paidAt: "2026-07-31",
          paidAmount: "¥50,000.00",
          voucherName: voucherAttached ? "付款凭证.pdf" : "未上传付款凭证",
          financeRecordedAmount: "—",
          unrecordedAmount: "—",
          coverageStatus: "已登记"
        }]
      : [],
    evidenceFiles: [],
    approvalTimeline: [],
    availableActions: [
      {
        key: "record_execution",
        label: "登记实际付款",
        kind: "primary",
        enabled: true,
        disabledReason: null,
        requiredRoles: ["finance_staff"]
      }
    ],
    primaryAction: "record_execution",
    disabledReasons: [],
    traceRules: [
      "只有实际付款与唯一付款凭证会占用项目资金。"
    ],
    executionBlockMessage:
      "登记实际付款后才会更新已付金额。",
    chainLinks: []
  };
}

async function mockPaymentExecutionShell(page: Page) {
  await mockPaymentDetailReaders(page);
  await page.route("**/api/auth/login", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        user: {
          id: "payment-execution-e2e-user",
          name: "实际付款验收用户",
          phone: "13900000000",
          mustChangePassword: false,
          roleKeys: ["contract_staff", "finance_staff"],
          globalRoleKeys: ["contract_staff", "finance_staff"]
        },
        tokens: {
          accessToken: "payment-execution-e2e-access-token",
          refreshToken: "payment-execution-e2e-refresh-token",
          expiresIn: 900
        }
      })
    })
  );
  await page.route((url) => url.pathname === "/api/me/work-items", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        generatedAt: "2026-07-31T08:00:00.000Z",
        visibleProjectCount: 1,
        queues: { pending: [], blocked: [], started: [] },
        approvalCenter: {
          pendingApproval: [],
          startedByMe: [],
          handledByMe: [],
          delegatedToMe: [],
          overdueReminder: []
        }
      })
    })
  );
  await page.route(
    "**/api/approval-delegations/user-options",
    (route) =>
      route.fulfill({
        contentType: "application/json",
        body: "[]"
      })
  );
  await page.route(/\/api\/payment-executions\/(?:work-items|recorded-items)$/u, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({ json: { items: [], total: 0 } });
  });
}

async function mockPaymentExecutionRequests(
  page: Page,
  capture: PaymentExecutionRequestCapture,
  paymentId: string
) {
  let recorded = false;
  let recordedResultKey = "";
  let voucherAttached = false;
  await mockApprovalProgress(page, [
    { businessType: "payment_request", businessId: paymentId }
  ]);
  await page.route((url) => url.pathname === "/api/fund-accounts", async (route) => {
    await route.fulfill({
      json: {
        accounts: [
          {
            scopeKey: "company:company-1",
            kind: "company",
            companyEntityId: "company-1",
            name: "测试公司账户",
            balanceYuan: recorded ? "50000.0000" : "100000.0000",
            asOfDate: "2026-07-01",
            currentRegistrationId: "reg-1",
            unallocatedPaymentAmountYuan: "0.0000",
            sources: [
              {
                id: "src-1",
                sourceName: "项目专款",
                sourceStatus: "known",
                projectStatus: "project",
                projectId: "project-1",
                amountYuan: recorded ? "50000.0000" : "100000.0000",
                pendingAllocation: false
              }
            ]
          }
        ],
        projects: [{ id: "project-1", code: "P001", name: "实际付款 P0 项目" }],
        notice: ""
      }
    });
  });
  await page.route((url) => url.pathname === "/api/payment-executions/work-items", async (route) => {
    await route.fulfill({
      json: recorded
        ? { items: [], total: 0 }
        : {
            items: [
              {
                paymentId,
                paymentRequestId: paymentId,
                code: paymentId,
                projectId: "project-1",
                projectName: "实际付款 P0 项目",
                payeeName: "城建物资公司",
                paymentMatter: "实际付款登记浏览器验收",
                paidAmountCents: "0",
                remainingAmountCents: "5000000",
                expectedPaymentUpdatedAt: "2026-07-31T08:00:00.000Z"
              }
            ],
            total: 1
          }
    });
  });
  await page.route((url) => url.pathname === "/api/payment-executions/recorded-items", async (route) => {
    await route.fulfill({
      json: recorded
        ? {
            items: [
              {
                executionId: "execution-p0",
                paymentId,
                paymentRequestId: paymentId,
                code: paymentId,
                projectId: "project-1",
                projectName: "实际付款 P0 项目",
                payeeName: "城建物资公司",
                amountCents: "5000000",
                paidAt: "2026-07-31",
                registeredByName: "实际付款验收用户",
                actualPayerName: "测试公司账户",
                voucherPending: !voucherAttached,
                canSupplementVoucher: !voucherAttached,
                resultKey: recordedResultKey || "result-p0"
              }
            ],
            total: 1
          }
        : { items: [], total: 0 }
    });
  });
  await page.route(
    `**/api/payment-executions/${paymentId}/registration-options`,
    async (route) => {
      capture.order.push("GET /registration-options");
      await route.fulfill({
        json: {
          paymentId,
          paymentRequestId: paymentId,
          code: paymentId,
          projectId: "project-1",
          projectName: "实际付款 P0 项目",
          paidAmountCents: recorded ? "5000000" : "0",
          remainingAmountCents: recorded ? "0" : "5000000",
          expectedPaymentUpdatedAt: "2026-07-31T08:00:00.000Z",
          canRegisterPayment: !recorded,
          contractHistoryBasis: { required: false, fingerprint: "", records: [] },
          originalResults: [],
          accounts: [
            {
              scopeKey: "company:company-1",
              name: "测试公司账户",
              eligible: true,
              reason: null,
              currentRegistrationId: "reg-1"
            }
          ]
        }
      });
    }
  );
  await page.route(
    `**/api/payment-executions/${paymentId}/registrations`,
    async (route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      capture.order.push("POST /registrations");
      capture.executionBodies.push(body);
      recorded = true;
      recordedResultKey = String(body.idempotencyKey ?? "result-p0");
      await route.fulfill({
        status: 201,
        json: {
          id: "execution-p0",
          idempotencyKey: body.idempotencyKey,
          paymentRequestId: paymentId,
          amountCents: body.amountCents,
          paidAt: body.paidAt
        }
      });
    }
  );
  await page.route("**/api/payment-executions/results/*", async (route) => {
    await route.fulfill({
      json: {
        status: "recorded",
        canSupplementVoucher: !voucherAttached,
        execution: {
          executionId: "execution-p0",
          paymentId,
          amountCents: "5000000",
          paidAt: "2026-07-31",
          voucherPending: !voucherAttached
        }
      }
    });
  });
  await page.route(
    "**/api/payment-executions/execution-p0/voucher-file-uploads",
    async (route) => {
      const requestBody =
        route.request().postDataBuffer()?.toString("utf8") ?? "";
      const idempotencyKey =
        /name="idempotencyKey"\r\n\r\n([^\r\n]+)/u.exec(
          requestBody
        )?.[1] ?? "";
      capture.order.push("POST /voucher-upload");
      capture.uploadIdempotencyKeys.push(idempotencyKey);
      await route.fulfill({
        status: 201,
        json: {
          id: idempotencyKey,
          originalName: "付款凭证.pdf",
          mimeType: "application/pdf",
          sizeBytes: 18
        }
      });
    }
  );
  await page.route(
    "**/api/payment-executions/execution-p0/voucher",
    async (route) => {
      capture.order.push("POST /voucher-attach");
      voucherAttached = true;
      await route.fulfill({
        json: { voucherPending: false }
      });
    }
  );
  await page.route(
    `**/api/payments/${paymentId}`,
    async (route) => {
      capture.order.push("GET /payment");
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(
          paymentExecutionDetail(paymentId, { recorded, voucherAttached })
        )
      });
    }
  );
}

async function mockPaymentApprovalRequests(
  page: Page,
  requests: PaymentReviewRequest[],
  linkedDocuments: Parameters<typeof mockApprovalProgress>[1] = []
) {
  await mockApprovalProgress(page, [
    { businessType: "payment_request", businessId: "payment-review-approve", pending: true, canHandle: true },
    { businessType: "payment_request", businessId: "payment-review-reject", pending: true, canHandle: true },
    ...linkedDocuments
  ]);
  await page.route(/\/api\/payments\/payment-review-[^/]+(?:\/approval)?$/u, async (route) => {
    const request = route.request();
    const segments = new URL(request.url()).pathname
      .split("/")
      .filter(Boolean);
    const paymentId =
      segments.at(-1) === "approval"
        ? segments.at(-2) ?? ""
        : segments.at(-1) ?? "";
    const decision = paymentId.endsWith("reject")
      ? "reject"
      : "approve";
    requests.push({
      paymentId,
      method: request.method(),
      ...(request.method() === "POST"
        ? {
            body:
              request.postDataJSON() as Record<string, unknown>
          }
        : {})
    });

    if (request.method() === "POST") {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          id: paymentId,
          status:
            decision === "approve"
              ? "approved_pending_payment"
              : "rejected"
        })
      });
      return;
    }

    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        paymentApprovalDetail(paymentId, decision)
      )
    });
  });
}

async function loginForPaymentApproval(page: Page) {
  await page.goto("/login");
  await page
    .getByPlaceholder("请输入手机号")
    .fill("13900000000");
  await page
    .getByPlaceholder("请输入密码")
    .fill("Payment@2026");
  await page.getByRole("button", { name: "登录" }).click();
  await expect(
    page.getByRole("heading", { name: "首页" })
  ).toBeVisible();
}

async function loginForPaymentExecution(page: Page) {
  await page.goto("/login");
  await page
    .getByPlaceholder("请输入手机号")
    .fill("13900000000");
  await page
    .getByPlaceholder("请输入密码")
    .fill("Payment@2026");
  await page.getByRole("button", { name: "登录" }).click();
  await expect(
    page.getByRole("heading", { name: "首页" })
  ).toBeVisible();
}

function captureBrowserErrors(page: Page) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });
  return { consoleErrors, pageErrors };
}

async function expectPaymentPageHealthy(page: Page) {
  await expect(page.locator("#main-content")).not.toBeEmpty();
  await expectApprovalProgressLoaded(page);
  await expect(
    page.locator(
      "vite-error-overlay, #webpack-dev-server-client-overlay"
    )
  ).toHaveCount(0);
  await expectNoDocumentHorizontalOverflow(page);
}

async function expectControlNotObscured(control: Locator) {
  const state = await control.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const topElement = document.elementFromPoint(centerX, centerY);
    return {
      rect: {
        bottom: rect.bottom,
        height: rect.height,
        left: rect.left,
        right: rect.right,
        top: rect.top,
        width: rect.width
      },
      viewport: {
        height: window.innerHeight,
        width: window.innerWidth
      },
      inViewport:
        rect.width > 0 &&
        rect.height > 0 &&
        rect.left >= 0 &&
        rect.top >= 0 &&
        rect.right <= window.innerWidth &&
        rect.bottom <= window.innerHeight,
      unobscured:
        topElement === element ||
        (topElement !== null && element.contains(topElement))
    };
  });
  expect(
    {
      inViewport: state.inViewport,
      unobscured: state.unobscured
    },
    JSON.stringify(state)
  ).toEqual({
    inViewport: true,
    unobscured: true
  });
}

async function doubleActivate(control: Locator) {
  await control.evaluate((element) => {
    (element as HTMLButtonElement).click();
    (element as HTMLButtonElement).click();
  });
}

async function exercisePaymentExecution(
  page: Page,
  paymentId: string,
  testInfo: TestInfo,
  screenshotName: string
) {
  await page.goto(`/付款管理/${paymentId}`);
  expect(decodeURIComponent(new URL(page.url()).pathname)).toBe(
    `/付款管理/${paymentId}`
  );
  await expect(
    page.getByRole("heading", {
      name: "实际付款登记浏览器验收",
      exact: true
    })
  ).toBeVisible();
  await expectPaymentPageHealthy(page);

  await page
    .getByRole("button", { name: "前往实付登记", exact: true })
    .first()
    .click();
  const panel = page.getByRole("region", { name: "共享实付待办" });
  await expect(panel).toBeVisible();
  const openRegBtn = panel.getByRole("button", { name: "办理实付登记", exact: true });
  await expect(openRegBtn).toBeEnabled();
  await openRegBtn.scrollIntoViewIfNeeded();
  await expectControlNotObscured(openRegBtn);
  await openRegBtn.evaluate((element) => {
    (element as HTMLButtonElement).click();
  });

  const form = page.getByRole("region", { name: "实际付款登记" });
  await expect(form).toBeVisible();
  await form.locator('[aria-label="实付金额（元）"] input').fill("50000");
  const paidAtInput = await form
    .locator('[aria-label="实际付款日期"] input')
    .inputValue();
  expect(paidAtInput).toBe("2026-07-31");

  await form.locator('[aria-label="实际付款资金"] .t-select').click();
  await page.locator(".t-select__dropdown:visible").getByText("测试公司账户", { exact: true }).click();
  await form.locator('[aria-label="本人当前密码"] input').fill("Payment@2026");

  const openExecutionDialog = form.getByRole("button", {
    name: "确认登记这笔实付",
    exact: true
  });
  await openExecutionDialog.scrollIntoViewIfNeeded();
  await expectControlNotObscured(openExecutionDialog);
  await openExecutionDialog.click();

  const dialog = page
    .locator(".t-dialog:visible")
    .filter({ hasText: "确认登记系统外已支付的款项" });
  await expect(dialog).toBeVisible();
  const confirm = dialog.getByRole("button", {
    name: "已核实并确认登记",
    exact: true
  });
  await expectControlNotObscured(confirm);
  await page.screenshot({
    path: path.join(testInfo.outputDir, screenshotName),
    fullPage: false
  });
  await doubleActivate(confirm);
  await expect(
    page.getByText("实际付款已登记，电子凭证待补充。", { exact: true })
  ).toBeVisible();

  const coverageSection = page.getByRole("region", { name: "实付与入账记录" });
  await coverageSection.getByRole("button", { name: "补充电子凭证", exact: true }).first().click();
  const voucherSection = page.getByRole("region", { name: "后补电子付款凭证" });
  await expect(voucherSection).toBeVisible();
  await expect(
    voucherSection.getByRole("button", { name: "选择电子付款凭证", exact: true })
  ).toBeEnabled();
  await voucherSection.locator('input[type="file"]').first().setInputFiles({
    name: "付款凭证.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("payment-voucher-p0")
  });
  const lockVoucherBtn = voucherSection.getByRole("button", {
    name: "确认提交锁定",
    exact: true
  });
  await expect(lockVoucherBtn).toBeEnabled();
  await doubleActivate(lockVoucherBtn);
  await expect(voucherSection).toHaveCount(0);
  await expectPaymentPageHealthy(page);
  return paidAtInput;
}

test("separates the payment ledger from the contract-linked creation workbench", async ({
  page
}, testInfo) => {
  let createdBody: Record<string, unknown> | null = null;
  let workbenchUnifiedReads = 0;
  await page.route((url) => url.pathname === "/api/me/notifications", route =>
    route.fulfill({ json: { unreadCount: 0, items: [] } }));
  await page.route("**/api/user-form-drafts*", route =>
    route.fulfill({ json: { items: [], draft: null } }));
  await page.route("**/api/approval-insights/duplicate-radar*", route =>
    route.fulfill({
      json: {
        hasDuplicates: false,
        fileHashMatches: [],
        nearDuplicateMatches: []
      }
    }));
  await page.route("**/api/projects/*/operating-profile", route =>
    route.fulfill({
      json: {
        projectId: "project-1",
        contractingMode: "external_construction_enterprise",
        constructionEnterprise: null,
        generalContractor: null,
        participatingCompanies: []
      }
    }));
  await page.route("**/api/payment-executions/recorded-items", async (route) => {
    expect(route.request().method()).toBe("GET");
    await route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.route("**/api/payment-executions/work-items", route =>
    route.fulfill({ json: { items: [], total: 0 } }));
  await page.route("**/api/contract-relationship-ledger?*", route =>
    route.fulfill({ json: { readAt: "2026-11-25T01:00:00.000Z", rows: [], totals: [], notice: "" } }));
  await page.route("**/api/operating-projections/as-of?*", route =>
    route.fulfill({ json: {
      asOf: { businessDate: "2026-11-25", readAt: "2026-11-25T01:00:00.000Z" },
      integrity: { statusLabel: "金额完整", moneyComplete: true, notices: [] },
      operating: { receivableCents: "0", payableCents: "0" },
      actualFunds: { companyProjectFundsCents: "0", companyAdvanceForProjectCents: "0" }
    } }));

  await page.route("**/api/auth/login", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        user: {
          id: "finance-e2e-user",
          name: "财务验收用户",
          phone: "13900000000",
          mustChangePassword: false,
          roleKeys: ["contract_staff", "finance_staff"],
          globalRoleKeys: ["contract_staff", "finance_staff"]
        },
        tokens: {
          accessToken: "payment-e2e-access-token",
          refreshToken: "payment-e2e-refresh-token",
          expiresIn: 900
        }
      })
    })
  );
  await page.route((url) => url.pathname === "/api/me/work-items", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        generatedAt: new Date().toISOString(),
        visibleProjectCount: 1,
        queues: { pending: [], blocked: [], started: [] },
        approvalCenter: {
          pendingApproval: [],
          startedByMe: [],
          handledByMe: [],
          delegatedToMe: [],
          overdueReminder: []
        }
      })
    })
  );
  await page.route("**/api/approval-delegations/user-options", (route) =>
    route.fulfill({ contentType: "application/json", body: "[]" })
  );
  await page.route("**/api/projects", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify([{ id: "project-1", code: "P001", name: "科技园项目" }])
    })
  );
  await page.route("**/api/contracts/payment-create-options?*", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify([
        {
          contractId: "contract-1",
          contractVersionId: "version-1",
          contractNo: "HT-2026-001",
          contractName: "科技园钢材采购合同",
          counterparty: "城建物资公司",
          amountCents: "12500000",
          versionLabel: "v1",
          contractStatus: "effective",
          contractStatusLabel: "已生效",
          contractTypeKey: "material_purchase",
          source: "system",
          sourceLabel: "系统合同",
          takeoverLevel: null,
          takeoverStatus: null,
          takeoverStatusLabel: null,
          historicalBalanceConfirmedAt: null,
          canCreateSettlement: true,
          settlementUnavailableReason: null,
          canCreatePayment: true,
          paymentUnavailableReason: null,
          settlements: [
            {
              settlementId: "settlement-1",
              settlementNo: "JS-2026-001",
              periodLabel: "2026-06",
              amountCents: "5000000",
              payableAmountCents: "5000000",
              paidAmountCents: "0",
              status: "effective",
              statusLabel: "已生效",
              canCreatePayment: true,
              unavailableReason: null
            }
          ]
        }
      ])
    })
  );
  await page.route("**/api/payments/create-capability?projectId=*", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ projectId: "project-1", availableActions: ["create_payment"] })
    })
  );
  const paymentAgreementText = "结算后 30 日支付 80%，提交验收证明。";
  await page.route("**/api/projects/project-1/signed-contract-settlements/payment-basis?*", (route) =>
    route.fulfill({
      json: {
        latestConfirmed: {
          id: "signed-negative", number: "JS-NEG-001", amountYuan: "-5.0000",
          confirmedAt: "2026-11-25T01:00:00.000Z", source: "signed_registration", attachmentFileIds: []
        },
        confirmedHistory: [], contractAttachmentIds: [], canReadSignedAttachments: false,
        confirmedYuan: "85.0000", paymentAgreementText,
        downstreamCapacity: {
          recordedPaidYuan: "0.0000", outstandingYuan: "80.0000", unoccupiedYuan: "5.0000",
          wholeCentLimit: "500", advancePaidYuan: "0.0000", unsettledAdvanceYuan: "0.0000",
          overpayYuan: "0.0000", abnormalOverpayYuan: "0.0000", capacityShortfallYuan: "0.0000", suspended: false
        }
      }
    })
  );
  await page.route("**/api/payments/workbench-unified*", (route) => {
    workbenchUnifiedReads += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        items: [],
        meta: { page: 1, pageSize: 20, total: 0, totalPages: 0 },
        viewCounts: { in_progress: 0, my_drafts: 0, returned_for_revision: 0, ended: 0 },
        stageCounts: { in_approval: 0, approved_pending_payment: 0, partially_paid: 0, pending_confirm: 0, returned_for_revision: 0 },
        paidLedgerCrossCount: { canReadLedger: true, paidTotal: 0, paidByCategory: { inside: 0, outside: 0, non_contract: 0 }, unclassifiedCount: 0 }
      })
    });
  });
  await page.route(/\/api\/payments(?:\?.*)?$/u, async (route) => {
    if (route.request().method() === "POST") {
      createdBody = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ id: "payment-1", code: "FK-E2E-001" })
      });
      return;
    }
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        rows: [],
        pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 },
        viewCounts: { formal_ledger: 0, my_drafts: 0, returned_for_revision: 0, ended: 0 },
        statistics: { formalRequestedAmountCents: "0", formalPaidAmountCents: "0",
          pendingApproval: 0, pendingPayment: 0, paid: 0 }
      })
    });
  });
  await page.route("**/api/payments/FK-E2E-001", (route) =>
    route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({ message: "E2E 仅验证创建后路由" })
    })
  );

  await page.goto("/login");
  await page.getByPlaceholder("请输入手机号").fill("13900000000");
  await page.getByPlaceholder("请输入密码").fill("Payment@2026");
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page.getByRole("heading", { name: "首页" })).toBeVisible();

  await page.goto("/付款工作台");
  await expect(page.getByRole("heading", { name: "付款工作台", exact: true })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("payment-ledger-1440.png"),
    fullPage: true
  });
  await page.getByTestId("payment-workbench-create-btn").click();
  await expect(page).toHaveURL(/%E4%BB%98%E6%AC%BE%E5%B7%A5%E4%BD%9C%E5%8F%B0\/%E6%96%B0%E5%BB%BA/u);
  await expect(page.getByRole("heading", { name: "新建付款申请", level: 1 })).toBeVisible();

  const selects = page.locator(".create-grid .t-select");
  await expect(selects).toHaveCount(4);
  await selects.nth(1).click();
  await page
    .getByText("HT-2026-001 · 科技园钢材采购合同 · 城建物资公司", { exact: true })
    .last()
    .click();
  await selects.nth(2).click();
  await page.getByText("已签结算最近确认一期", { exact: true }).last().click();
  const signedBasis = page.getByLabel("已签结算付款依据", { exact: true });
  await expect(signedBasis).toContainText(paymentAgreementText);
  await expect(signedBasis).toContainText("最近确认：JS-NEG-001 · 本期 -5.0000 元");
  await expect(signedBasis).toContainText("可付 ¥5.00");
  await expect(signedBasis).not.toContainText("500 分");
  await selects.nth(2).click();
  await page.getByText("单张结算付款", { exact: true }).last().click();
  await selects.nth(3).click();
  await page.getByText("JS-2026-001 · 2026-06 · ¥50,000.00", { exact: true }).last().click();

  await page.getByPlaceholder("FK-2026-007").fill("FK-E2E-001");
  await page.getByPlaceholder("请输入申请金额").fill("50000.00");
  for (const viewport of [{ width: 1440, height: 900 }, { width: 820, height: 1024 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await expect(page.getByPlaceholder("请输入申请金额")).toBeVisible();
    await expect.poll(() => page.evaluate(() =>
      document.documentElement.scrollWidth - document.documentElement.clientWidth
    )).toBeLessThanOrEqual(1);
    await page.screenshot({
      path: testInfo.outputPath(`payment-workbench-${viewport.width}.png`),
      fullPage: true
    });
  }
  await page.getByRole("button", { name: "创建付款申请" }).click();

  await expect
    .poll(() => decodeURIComponent(new URL(page.url()).pathname))
    .toBe("/付款管理/FK-E2E-001");
  await expect.poll(() => workbenchUnifiedReads).toBeGreaterThan(0);
  expect(createdBody).toEqual({
    sourceType: "settlement",
    code: "FK-E2E-001",
    requestedAmountCents: "5000000",
    settlementId: "settlement-1"
  });
});

test("财务从付款原单返回已筛选和排序的台账，并在原行移出后回到筛选", async ({ page }, testInfo) => {
  await mockPaymentApprovalShell(page, "finance_staff");
  await mockPaymentApprovalRequests(page, []);
  await page.route("**/api/payment-executions/work-items", (route) => route.fulfill({
    json: { items: [], total: 0 }
  }));
  await page.route("**/api/operating-projections/as-of?*", (route) => route.fulfill({
    json: {
      asOf: { businessDate: "2026-11-25", readAt: "2026-11-25T01:00:00.000Z" },
      integrity: { statusLabel: "金额完整", moneyComplete: true, notices: [] },
      operating: { receivableCents: "0", payableCents: "0" },
      actualFunds: { companyProjectFundsCents: "0", companyAdvanceForProjectCents: "0" }
    }
  }));
  await page.route("**/api/payment-executions/recorded-items", (route) => route.fulfill({
    json: { items: [], total: 0 }
  }));
  await page.route("**/api/contract-relationship-ledger?*", (route) => route.fulfill({
    json: { readAt: "2026-11-25T01:00:00.000Z", rows: [], totals: [], notice: "" }
  }));

  const firstRow = {
    rowKey: "payment_request:finance-payment-first",
    recordKind: "payment_request",
    entityId: "finance-payment-first",
    paymentRequestId: "finance-payment-first",
    draftId: null,
    code: "FK-445-001",
    title: "第一笔材料付款申请",
    relationship: "inside",
    relationshipLabel: "表内合同",
    sourceMode: "payment_request",
    sourceModeLabel: "合同付款申请",
    projectId: "project-1",
    projectName: "科技园项目",
    projectContractingMode: "external_construction_enterprise",
    contractId: "con-445",
    contractNo: "HT-445",
    contractName: "科技园材料合同",
    signingParty: "建工公司",
    payeeName: "海川材料",
    paymentPlanId: null,
    paymentPlanCode: null,
    paymentPlanTitle: null,
    paymentSubjectType: "company",
    requestedAmountCents: "50000",
    approvedAmountCents: "50000",
    payableAmountCents: "50000",
    paidAmountCents: "0",
    remainingAmountCents: "50000",
    voidedRemainingAmountCents: "0",
    isRemainingVoided: false,
    amountDisplay: "¥500.00",
    paymentProgressSummary: null,
    status: "in_approval",
    statusLabel: "审批中",
    bucket: "in_progress",
    stage: "in_approval",
    stageLabel: "审批中",
    closureKind: null,
    capacitySuspended: false,
    currentHandlerLabel: "财务主管",
    isMyTurn: false,
    returnReason: null,
    ownerUserId: "u-1",
    ownerName: "合同员",
    createdAt: "2026-11-25T01:00:00.000Z",
    updatedAt: "2026-11-25T01:00:00.000Z",
    targetPath: "/付款管理/finance-payment-first",
    primaryActionLabel: "查看详情",
    canDeleteDraft: false,
    canAbandonReturned: false
  };
  const lastRow = {
    ...firstRow,
    rowKey: "payment_request:payment-review-approve",
    entityId: "payment-review-approve",
    paymentRequestId: "payment-review-approve",
    code: "FK-P0-APPROVE",
    targetPath: "/付款管理/payment-review-approve"
  };
  const queries: URLSearchParams[] = [];
  const exportQueries: URLSearchParams[] = [];
  await page.route((url) => url.pathname === "/api/payments/workbench-unified/export", (route) => {
    exportQueries.push(new URL(route.request().url()).searchParams);
    return route.fulfill({
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      headers: { "content-disposition": "attachment; filename=payment-workbench.xlsx" },
      body: "fixture workbook"
    });
  });
  let visibleLastRow = true;
  await page.route((url) => url.pathname === "/api/payments/workbench-unified", (route) => {
    const query = new URL(route.request().url()).searchParams;
    queries.push(query);
    const number = Number(query.get("page") || "1");
    const filtered = query.get("keyword") === "海川材料";
    const total = visibleLastRow ? 21 : 20;
    return route.fulfill({
      json: {
        items: number === 1 ? [firstRow] : filtered && visibleLastRow && query.get("sort") ? [lastRow] : [],
        meta: { page: number, pageSize: 20, total, totalPages: Math.ceil(total / 20) },
        viewCounts: { in_progress: total, my_drafts: 0, returned_for_revision: 0, ended: 0 },
        stageCounts: { in_approval: total, approved_pending_payment: 0, partially_paid: 0, pending_confirm: 0, returned_for_revision: 0 },
        paidLedgerCrossCount: { canReadLedger: true, paidTotal: 0, paidByCategory: { inside: 0, outside: 0, non_contract: 0 }, unclassifiedCount: 0 }
      }
    });
  });

  await loginForPaymentApproval(page);
  await page.goto("/付款工作台");
  await expect(page.getByText(firstRow.code).first()).toBeVisible();
  const keyword = page.getByPlaceholder("搜索付款编号、合同、项目、收款方或付款事由");
  await keyword.fill("海川材料");
  await page.getByRole("button", { name: "执行筛选查询" }).click();
  await expect.poll(() => queries.at(-1)?.get("keyword")).toBe("海川材料");
  await page.getByRole("columnheader", { name: "申请/批复金额（元）" }).locator(".t-table__sort-icon").first().click();
  await expect.poll(() => queries.at(-1)?.get("sort")).toMatch(/^amount:(asc|desc)$/);
  const sort = queries.at(-1)?.get("sort");
  await page.locator(".t-pagination").getByText("2", { exact: true }).click();
  const row = page.getByRole("row").filter({ hasText: lastRow.code });
  await row.getByRole("link", { name: "查看详情" }).click();
  await expect(page.getByRole("heading", { name: "桌面付款审批验收", exact: true })).toBeVisible();

  await page.goBack();
  await expect(keyword).toHaveValue("海川材料");
  expect(queries.at(-1)?.get("sort")).toBe(sort);
  await page.getByTestId("payment-workbench-more-btn").click();
  const downloadedExport = page.waitForEvent("download");
  await page.getByText("导出当前筛选", { exact: true }).click();
  expect((await downloadedExport).suggestedFilename()).toContain(".xlsx");
  expect(exportQueries.at(-1)?.get("keyword")).toBe("海川材料");
  expect(exportQueries.at(-1)?.get("sort")).toBe(sort);
  expect(exportQueries.at(-1)?.get("page")).toBeNull();
  visibleLastRow = false;

  for (const width of [1280, 820, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expectNoDocumentHorizontalOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`payment-ledger-${width}.png`) });
  }
});

test("手机待办核对两份来源文件后批准同一付款单，财务台账读回已批待付", async ({ page, browser }, testInfo) => {
  const approvalRequests: PaymentReviewRequest[] = [];
  const executionWrites: string[] = [];
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (request.method() === "POST" &&
      (pathname.startsWith("/api/payment-executions/") || pathname.endsWith("/executions"))) {
      executionWrites.push(pathname);
    }
  });
  await mockPaymentApprovalShell(page);
  await mockPaymentApprovalRequests(page, approvalRequests, [
    { businessType: "settlement", businessId: "JS-445" },
    { businessType: "contract_version", businessId: "contract-version-445" }
  ]);
  await page.route((url) => url.pathname === "/api/me/work-items", (route) => route.fulfill({
    json: {
      generatedAt: "2026-11-25T01:00:00.000Z",
      visibleProjectCount: 1,
      queues: { pending: [], blocked: [], started: [] },
      approvalCenter: {
        pendingApproval: [{
          id: "pending-445", type: "approval", title: "科技园项目付款审批",
          projectName: "科技园项目", businessCode: "FK-P0-APPROVE",
          amountText: "¥12,345.67", currentNode: "董事长/总经理或签",
          stayedText: "今天", canHandle: true, targetPath: "/付款管理/payment-review-approve"
        }],
        startedByMe: [], handledByMe: [], delegatedToMe: [], overdueReminder: []
      }
    }
  }));

  const settlementDocument = {
    recordId: "settlement-file-record", fileId: "settlement-file",
    fileName: "结算核对单.pdf", purpose: "结算归档件", mimeType: "application/pdf",
    sizeBytes: 1024, statusLabel: "已归档", uploadedByName: "合同员",
    uploadedAt: "2026-11-25T01:00:00.000Z", canDownload: true
  };
  await page.route("**/api/settlements/JS-445", (route) => route.fulfill({
    json: {
      id: "JS-445", settlementId: "settlement-445", title: "JS-445 · 关联结算",
      meta: [{ label: "当前状态", value: "已生效", tone: "success" }],
      baseInfo: [{ label: "结算编号", value: "JS-445" }],
      settlementLines: [], disabledReasons: [],
      availableActions: [{ key: "download_archive", label: "下载文件", enabled: true }],
      archiveFiles: [settlementDocument],
      chainLinks: [{ label: "关联合同", to: "/contracts/HT-445?versionId=contract-version-445&sourceDocument=1" }]
    }
  }));
  let returnedContractVersion = "contract-version-445";
  await page.route((url) => url.pathname === "/api/contracts/HT-445", (route) => {
    expect(new URL(route.request().url()).searchParams.get("versionId")).toBe("contract-version-445");
    return route.fulfill({
      json: {
        id: "HT-445", contractVersionId: returnedContractVersion, title: "HT-445 · 材料采购合同",
        meta: [{ label: "当前状态", value: "已生效", tone: "success" }],
        baseInfo: [{ label: "合同金额", value: "¥50,000.00" }],
        effectivenessSteps: [], paymentTermStages: [], settlementBlockMessage: "",
        settlementPayment: { summary: [], settlementRows: [], paymentRows: [], calculationNote: "" },
        archiveFiles: [],
        formalFiles: [{
          formalFileId: "formal-file-445", purpose: "mutually_signed_final",
          fileId: "contract-file", fileName: "双方签署合同.pdf", pageCount: 2,
          status: "active", uploadedByUserId: "contract-staff"
        }],
        approvalTimeline: [], availableActions: [], disabledReasons: [], chainLinks: [], changeVersions: []
      }
    });
  });
  const readRequests: string[] = [];
  const ticketRequests: string[] = [];
  for (const file of [settlementDocument, { fileId: "contract-file", fileName: "双方签署合同.pdf" }]) {
    const path = `/files/${file.fileId}`;
    const action = "create_private_file_download_ticket";
    await page.route(`**/api${path}/download-ticket-capability`, (route) => route.fulfill({
      json: { availableActions: [action], action: { key: action, enabled: true } }
    }));
    await page.route(`**/api${path}/download-ticket`, (route) => {
      expect(route.request().method()).toBe("POST");
      ticketRequests.push(file.fileId);
      return route.fulfill({
        json: { downloadUrl: `${path}/download?ticket=fixture-${file.fileId}`, fileName: file.fileName }
      });
    });
    await page.context().route(`**/api${path}/download?ticket=fixture-${file.fileId}`, (route) => {
      readRequests.push(file.fileId);
      return route.fulfill({
        contentType: "application/pdf",
        headers: { "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}` },
        body: `%PDF-1.7 fixture-${file.fileId}`
      });
    });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await loginForPaymentApproval(page);
  await page.goto("/审批中心");
  await page.getByRole("button", { name: "打开原单及附件" }).click();
  await expect(page.getByRole("heading", { name: "桌面付款审批验收", exact: true })).toBeVisible();
  const original = page.getByRole("region", { name: "付款原单与附件" });
  await expect(original.getByRole("button", { name: "查看关联结算文件" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("payment-original-mobile.png") });
  await original.getByRole("button", { name: "查看关联结算文件" }).click();
  await expect(page.getByRole("heading", { name: "关联结算", exact: true })).toBeVisible();
  await page.locator(".detail-navigation").getByText("凭证资料", { exact: true }).click();
  await expect(page.getByText("结算核对单.pdf", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "下载文件", exact: true }).click();
  await page.getByRole("button", { name: "确认下载", exact: true }).click();
  await expect.poll(() => readRequests).toEqual(["settlement-file"]);
  await page.locator(".detail-navigation").getByText("关联与审计", { exact: true }).click();
  await page.getByRole("region", { name: "结算关联与审计" }).getByText("关联合同", { exact: true }).click();
  await expect(page.getByRole("heading", { name: "材料采购合同", exact: true })).toBeVisible();
  await page.locator(".detail-navigation").getByText("凭证资料", { exact: true }).click();
  const contractFile = page.locator(".formal-evidence-item").filter({ hasText: "双方签署合同.pdf" });
  await expect(contractFile).toBeVisible();
  await contractFile.getByRole("button", { name: "下载文件", exact: true }).click();
  const downloadedContract = page.waitForEvent("download");
  await page.getByRole("button", { name: "确认下载", exact: true }).click();
  expect((await downloadedContract).suggestedFilename()).toBe("双方签署合同.pdf");
  expect(readRequests).toEqual(["settlement-file", "contract-file"]);

  // Some retained legacy contracts can answer an exact lookup with the current version.
  returnedContractVersion = "newer-contract-version-445";
  await page.reload();
  await expect(page.getByText(/无法读取该业务单据绑定的合同版本/u)).toBeVisible();
  await expect(page.getByText("双方签署合同.pdf", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "下载文件", exact: true })).toHaveCount(0);
  expect(ticketRequests).toEqual(["settlement-file", "contract-file"]);
  await page.goBack();
  await page.goBack();
  await expect(original.getByRole("button", { name: "查看关联结算文件" })).toBeVisible();
  await expectNoDocumentHorizontalOverflow(page);
  const inlineApproval = page.getByTestId("jg-inline-approval-panel");
  await inlineApproval.locator('button[data-action="approve"]').click();
  const confirmation = page.locator(".t-popup:visible").filter({ hasText: "确认批准付款" });
  await expect(confirmation).toBeVisible();
  const approve = confirmation.getByRole("button", { name: "确认通过", exact: true });
  await expectControlNotObscured(approve);
  await page.screenshot({ path: testInfo.outputPath("payment-confirm-mobile.png") });
  await doubleActivate(approve);
  await expect(page.getByText("付款审批已通过，当前仅进入已批待付。", { exact: true })).toBeVisible();
  const approvalPosts = approvalRequests.filter((request) => request.method === "POST");
  expect(approvalPosts).toHaveLength(1);
  expect(approvalPosts[0]).toMatchObject({ paymentId: "payment-review-approve", body: { decision: "approve" } });

  const financeSession = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const financePage = await financeSession.newPage();
    await mockPaymentApprovalShell(financePage, "finance_staff");
    await financePage.route((url) => url.pathname === "/api/payments/workbench-unified", (route) => {
      const approved = approvalRequests.some((request) =>
        request.method === "POST" && request.paymentId === "payment-review-approve" && request.body?.decision === "approve"
      );
      return route.fulfill({ json: {
        items: [{
          rowKey: "payment_request:payment-review-approve",
          recordKind: "payment_request",
          entityId: "payment-review-approve",
          paymentRequestId: "payment-review-approve",
          draftId: null,
          code: "FK-P0-APPROVE",
          title: "海川材料付款申请",
          relationship: "inside",
          relationshipLabel: "表内合同",
          sourceMode: "payment_request",
          sourceModeLabel: "合同付款申请",
          projectId: "project-1",
          projectName: "科技园项目",
          projectContractingMode: "external_construction_enterprise",
          contractId: "con-445",
          contractNo: "HT-445",
          contractName: "材料合同",
          signingParty: "建工公司",
          payeeName: "海川材料",
          paymentPlanId: null,
          paymentPlanCode: null,
          paymentPlanTitle: null,
          paymentSubjectType: "company",
          requestedAmountCents: "1234567",
          approvedAmountCents: "1234567",
          payableAmountCents: "1234567",
          paidAmountCents: "0",
          remainingAmountCents: "1234567",
          voidedRemainingAmountCents: "0",
          isRemainingVoided: false,
          amountDisplay: "¥12,345.67",
          paymentProgressSummary: null,
          status: approved ? "approved_pending_payment" : "in_approval",
          statusLabel: approved ? "已批待付" : "审批中",
          bucket: "in_progress",
          stage: approved ? "approved_pending_payment" : "in_approval",
          stageLabel: approved ? "已批待付" : "审批中",
          closureKind: null,
          capacitySuspended: false,
          currentHandlerLabel: approved ? "出纳" : "董事长",
          isMyTurn: false,
          returnReason: null,
          ownerUserId: "u-1",
          ownerName: "合同员",
          createdAt: "2026-11-25T01:00:00.000Z",
          updatedAt: "2026-11-25T01:00:00.000Z",
          targetPath: "/付款管理/payment-review-approve",
          primaryActionLabel: approved ? "去登记实付" : "查看详情",
          canDeleteDraft: false,
          canAbandonReturned: false
        }],
        meta: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
        viewCounts: { in_progress: 1, my_drafts: 0, returned_for_revision: 0, ended: 0 },
        stageCounts: { in_approval: approved ? 0 : 1, approved_pending_payment: approved ? 1 : 0, partially_paid: 0, pending_confirm: 0, returned_for_revision: 0 },
        paidLedgerCrossCount: { canReadLedger: true, paidTotal: 0, paidByCategory: { inside: 0, outside: 0, non_contract: 0 }, unclassifiedCount: 0 }
      } });
    });
    await loginForPaymentApproval(financePage);
    await financePage.goto("/付款工作台");
    const payment = financePage.getByRole("row").filter({ hasText: "FK-P0-APPROVE" });
    await expect(payment).toContainText("已批待付");
    await expect(payment).toContainText("¥12,345.67");
  } finally {
    await financeSession.close();
  }
  expect(executionWrites).toEqual([]);
});

test("P0 desktop Chromium approves payment with a fresh four-coordinate preflight and one POST", async ({
  browserName,
  page
}, testInfo) => {
  expect(browserName).toBe("chromium");
  const requests: PaymentReviewRequest[] = [];
  const browserErrors = captureBrowserErrors(page);
  await mockPaymentApprovalShell(page);
  await mockPaymentApprovalRequests(page, requests);
  await page.setViewportSize({ width: 1366, height: 768 });
  await loginForPaymentApproval(page);

  await page.goto("/付款管理/payment-review-approve");
  expect(decodeURIComponent(new URL(page.url()).pathname)).toBe(
    "/付款管理/payment-review-approve"
  );
  await expect(
    page.getByRole("heading", {
      name: "桌面付款审批验收",
      exact: true
    })
  ).toBeVisible();
  await expectPaymentPageHealthy(page);
  const approvalPanel = page.getByTestId("jg-inline-approval-panel");
  await expect(approvalPanel).toBeVisible();
  await approvalPanel.getByRole("button", { name: "调整金额", exact: true }).click();
  await approvalPanel
    .locator(".payment-review-amount input")
    .fill("12345.67");
  await approvalPanel
    .getByPlaceholder("驳回或退回时必须填写原因")
    .fill("  同意按核定金额付款  ");
  await approvalPanel
    .locator('button[data-action="approve"]')
    .click();

  const approveDialog = page
    .locator(".t-popup:visible")
    .filter({ hasText: "确认批准付款" });
  await expect(approveDialog).toBeVisible();
  const confirmApprove = approveDialog.getByRole("button", {
    name: "确认通过",
    exact: true
  });
  await expectControlNotObscured(confirmApprove);
  await page.screenshot({
    path: path.join(
      testInfo.outputDir,
      "payment-review-approve-chromium-1366x768.png"
    ),
    fullPage: false
  });

  await doubleActivate(confirmApprove);
  await expect(
    page.getByText(
      "付款审批已通过，当前仅进入已批待付。",
      { exact: true }
    )
  ).toBeVisible();
  await expect
    .poll(() =>
      requests
        .filter(
          (request) =>
            request.paymentId === "payment-review-approve"
        )
        .map((request) => request.method)
    )
    .toEqual(["GET", "GET", "POST", "GET"]);

  const approvePosts = requests.filter(
    (request) =>
      request.paymentId === "payment-review-approve" &&
      request.method === "POST"
  );
  expect(approvePosts).toHaveLength(1);
  expect(approvePosts[0]?.body).toEqual({
    decision: "approve",
    approvedAmountCents: "1234567",
    comment: "同意按核定金额付款",
    expectedPaymentUpdatedAt:
      "2026-07-31T07:00:00.000Z",
    expectedApprovalInstanceId:
      "approval-payment-review-approve",
    expectedNodeIndex: 1,
    expectedApprovalUpdatedAt:
      "2026-07-31T07:05:00.000Z"
  });
  await expectPaymentPageHealthy(page);
  expect(browserErrors.consoleErrors).toEqual([]);
  expect(browserErrors.pageErrors).toEqual([]);
});

test("P0 mobile WebKit rejects payment without approved amount and one POST", async ({ browserName }, testInfo) => {
  expect(browserName).toBe("chromium");
  const baseURL = testInfo.project.use.baseURL;
  if (typeof baseURL !== "string") {
    throw new Error("Playwright baseURL 未配置");
  }
  const browser = await webkit.launch();
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: devices["iPhone 13"].deviceScaleFactor,
    hasTouch: true,
    isMobile: true,
    userAgent: devices["iPhone 13"].userAgent,
    baseURL
  });
  const page = await context.newPage();
  const requests: PaymentReviewRequest[] = [];
  const browserErrors = captureBrowserErrors(page);

  try {
    await mockPaymentApprovalShell(page);
    await mockPaymentApprovalRequests(page, requests);
    await loginForPaymentApproval(page);

    await page.goto("/付款管理/payment-review-reject");
    expect(decodeURIComponent(new URL(page.url()).pathname)).toBe(
      "/付款管理/payment-review-reject"
    );
    expect(
      await page.evaluate(() => ({
        height: window.innerHeight,
        userAgent: navigator.userAgent,
        width: window.innerWidth
      }))
    ).toEqual(
      expect.objectContaining({
        height: 844,
        width: 390,
        userAgent: expect.not.stringContaining("Chrome/")
      })
    );
    await expectNoDocumentHorizontalOverflow(page);
    await expect(
      page.getByRole("heading", {
        name: "移动付款驳回验收",
        exact: true
      })
    ).toBeVisible();
    await expectPaymentPageHealthy(page);
    const approvalPanel = page.getByTestId("jg-inline-approval-panel");
    await expect(approvalPanel).toBeVisible();
    await approvalPanel.getByRole("button", { name: "调整金额", exact: true }).click();
    await approvalPanel
      .locator(".payment-review-amount input")
      .fill("999.99");
    await approvalPanel
      .getByPlaceholder("驳回或退回时必须填写原因")
      .fill("  付款依据不足  ");
    const reject = approvalPanel.locator('button[data-action="reject"]');
    await reject.scrollIntoViewIfNeeded();
    await reject.click();

    const rejectDialog = page
      .locator(".t-popup:visible")
      .filter({ hasText: "确认驳回" });
    await expect(rejectDialog).toBeVisible();
    await rejectDialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(rejectDialog).toHaveCount(0);
    expect(requests.filter((request) => request.method === "POST")).toHaveLength(0);
    await reject.click();
    await expect(rejectDialog).toBeVisible();
    const confirmReject = rejectDialog.getByRole("button", {
      name: "确认驳回",
      exact: true
    });
    await expectControlNotObscured(confirmReject);
    await page.screenshot({
      path: path.join(
        testInfo.outputDir,
        "payment-review-reject-webkit-390x844.png"
      ),
      fullPage: false
    });

    await doubleActivate(confirmReject);
    await expect(
      page.getByText("付款审批已驳回。", { exact: true })
    ).toBeVisible();
    await expect
      .poll(() =>
        requests
          .filter(
            (request) =>
              request.paymentId === "payment-review-reject"
          )
          .map((request) => request.method)
      )
      .toEqual(["GET", "GET", "POST", "GET"]);

    const rejectPosts = requests.filter(
      (request) =>
        request.paymentId === "payment-review-reject" &&
        request.method === "POST"
    );
    expect(rejectPosts).toHaveLength(1);
    expect(rejectPosts[0]?.body).toEqual({
      decision: "reject",
      comment: "付款依据不足",
      expectedPaymentUpdatedAt:
        "2026-07-31T07:00:00.000Z",
      expectedApprovalInstanceId:
        "approval-payment-review-reject",
      expectedNodeIndex: 1,
      expectedApprovalUpdatedAt:
        "2026-07-31T07:05:00.000Z"
    });
    expect(rejectPosts[0]?.body).not.toHaveProperty(
      "approvedAmountCents"
    );
    await expectPaymentPageHealthy(page);
    expect(browserErrors.consoleErrors).toEqual([]);
    expect(browserErrors.pageErrors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test("P0 desktop Chromium records actual payment with one fresh GET, upload and POST", async ({
  browserName,
  page
}, testInfo) => {
  expect(browserName).toBe("chromium");
  const capture: PaymentExecutionRequestCapture = {
    order: [],
    uploadIdempotencyKeys: [],
    executionBodies: []
  };
  const browserErrors = captureBrowserErrors(page);
  await mockPaymentExecutionShell(page);
  await mockPaymentExecutionRequests(page, capture, "payment-execution-desktop");
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.clock.setFixedTime(
    new Date("2026-07-31T08:30:00.000Z")
  );
  await loginForPaymentExecution(page);

  const expectedPaidAt = await exercisePaymentExecution(
    page,
    "payment-execution-desktop",
    testInfo,
    "payment-execution-chromium-1366x768.png"
  );

  await expect
    .poll(() => capture.order)
    .toEqual([
      "GET /payment",
      "GET /registration-options",
      "POST /registrations",
      "GET /payment",
      "POST /voucher-upload",
      "POST /voucher-attach",
      "GET /payment"
    ]);
  expect(capture.uploadIdempotencyKeys).toHaveLength(1);
  expect(capture.uploadIdempotencyKeys[0]).toMatch(
    /^(?:jg-upload-)?[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
  );
  expect(capture.executionBodies).toHaveLength(1);
  expect(capture.executionBodies[0]).toEqual(
    expect.objectContaining({
      amountCents: "5000000",
      paidAt: expectedPaidAt,
      scopeKey: "company:company-1",
      expectedRegistrationId: "reg-1",
      openingTreatment: "not_included",
      autoAllocateSources: true,
      confirmationPassword: "Payment@2026",
      expectedPaymentUpdatedAt: "2026-07-31T08:00:00.000Z",
      idempotencyKey: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
      )
    })
  );
  expect(browserErrors.consoleErrors).toEqual([]);
  expect(browserErrors.pageErrors).toEqual([]);
});

test("P0 mobile WebKit records actual payment without duplicate upload or POST", async ({
  browserName
}, testInfo) => {
  expect(browserName).toBe("chromium");
  const baseURL = testInfo.project.use.baseURL;
  if (typeof baseURL !== "string") {
    throw new Error("Playwright baseURL 未配置");
  }
  const browser = await webkit.launch();
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor:
      devices["iPhone 13"].deviceScaleFactor,
    hasTouch: true,
    isMobile: true,
    userAgent: devices["iPhone 13"].userAgent,
    baseURL,
    timezoneId: "Asia/Shanghai"
  });
  const page = await context.newPage();
  const capture: PaymentExecutionRequestCapture = {
    order: [],
    uploadIdempotencyKeys: [],
    executionBodies: []
  };
  const browserErrors = captureBrowserErrors(page);

  try {
    await mockPaymentExecutionShell(page);
    await mockPaymentExecutionRequests(page, capture, "payment-execution-mobile");
    await page.clock.setFixedTime(
      new Date("2026-07-31T08:30:00.000Z")
    );
    await loginForPaymentExecution(page);
    expect(
      await page.evaluate(() => ({
        height: window.innerHeight,
        userAgent: navigator.userAgent,
        width: window.innerWidth
      }))
    ).toEqual(
      expect.objectContaining({
        height: 844,
        width: 390,
        userAgent: expect.not.stringContaining("Chrome/")
      })
    );

    const expectedPaidAt = await exercisePaymentExecution(
      page,
      "payment-execution-mobile",
      testInfo,
      "payment-execution-webkit-390x844.png"
    );
    await expectNoDocumentHorizontalOverflow(page);
    await expect
      .poll(() => capture.order)
      .toEqual([
        "GET /payment",
        "GET /registration-options",
        "POST /registrations",
        "GET /payment",
        "POST /voucher-upload",
        "POST /voucher-attach",
        "GET /payment"
      ]);
    expect(capture.uploadIdempotencyKeys).toHaveLength(1);
    expect(capture.executionBodies).toHaveLength(1);
    expect(capture.executionBodies[0]).toEqual(
      expect.objectContaining({
        amountCents: "5000000",
        paidAt: expectedPaidAt,
        scopeKey: "company:company-1",
        expectedRegistrationId: "reg-1",
        openingTreatment: "not_included",
        autoAllocateSources: true,
        confirmationPassword: "Payment@2026",
        expectedPaymentUpdatedAt: "2026-07-31T08:00:00.000Z",
        idempotencyKey: expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
        )
      })
    );
    await expectPaymentPageHealthy(page);
    expect(browserErrors.consoleErrors).toEqual([]);
    expect(browserErrors.pageErrors).toEqual([]);
  } finally {
    await browser.close();
  }
});
