import { expect, test, type Page } from "@playwright/test";
import { expectApprovalProgressLoaded, mockApprovalProgress } from "./helpers/approval-progress-mocks";
import {
  assertDialogAttachedToBody,
  assertInteractiveTargetsNotOccludedByMobileChrome,
  expectNoDocumentHorizontalOverflow
} from "./helpers/responsive-assertions";

async function mockRead(page: Page, path: string, json: unknown) {
  await page.route(url => url.pathname === path, route => {
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ json });
  });
}

async function loginWithMockedAuth(page: Page, roleKeys: string[], globalRoleKeys: string[] = []) {
  await page.route("**/api/approval-delegations/user-options", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify([]) })
  );
  await page.route("**/api/auth/login", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        user: {
          id: "e2e-user",
          name: "E2E 用户",
          phone: "13900000000",
          mustChangePassword: false,
          roleKeys,
          globalRoleKeys
        },
        tokens: { accessToken: "e2e-access-token", refreshToken: "e2e-refresh-token", expiresIn: 900 }
      })
    })
  );

  await page.goto("/login");
  await page.getByPlaceholder("请输入手机号").fill("13900000000");
  await page.getByPlaceholder("请输入密码").fill("E2e@2026");
  await page.getByRole("button", { name: "登录" }).click();
}

async function routeCoreDetailMocks(page: Page, enableSettlementArchive = false, paymentReviewGranted = () => false) {
  await mockRead(page, "/api/projects", []);
  await mockRead(page, "/api/contracts/contract-version-e2e/work-completions", { canRegister: false, entries: [] });
  await mockRead(page, "/api/contract-legacy-debt-offsets/contract-summary", {
    contractId: null,
    affiliateContractFactId: null,
    paperSettledCents: "0",
    paperSettledYuan: "0.00",
    confirmedOffsetCents: "0",
    confirmedOffsetYuan: "0.00",
    pendingOffsetCents: "0",
    pendingOffsetYuan: "0.00",
    cashReturnOffsetCents: "0",
    cashReturnOffsetYuan: "0.00",
    realProjectCostCents: "0",
    realProjectCostYuan: "0.00",
    remainingOffsettableCents: "0",
    remainingOffsettableYuan: "0.00",
    confirmedCount: 0,
    pendingCount: 0,
    canCreate: false,
    items: []
  });
  await mockRead(page, "/api/contract-legacy-debt-offsets", {
    items: [],
    summary: {
      totalConfirmedCount: 0,
      totalConfirmedAmountCents: "0",
      totalConfirmedAmountYuan: "0.00",
      totalPendingCount: 0,
      totalPendingAmountCents: "0",
      totalPendingAmountYuan: "0.00",
      bySupplier: [],
      byLegacyProject: []
    },
    canCreate: false,
    isFinanceDirector: false
  });
  await mockRead(page, "/api/company-pool-receipts", { items: [], canCreate: false });
  await mockRead(page, "/api/approval-forms/contract_version/contract-version-e2e/capability", { available: false });
  await mockRead(page, "/api/approval-forms/payment_request/FK-E2E-001/capability", { available: false });
  await mockRead(page, "/api/approval-forms/settlement/JS-E2E-001/capability", { available: false });
  await page.route(url => url.pathname === "/api/approval-insights/risk-summary", route => {
    const params = new URL(route.request().url()).searchParams;
    const businessType = params.get("businessType") ?? "contract";
    const businessId = params.get("businessId") ?? "E2E-001";
    return route.fulfill({
      json: {
        businessType,
        businessId,
        businessCode: businessId,
        title: "E2E 风控摘要",
        projectName: "E2E 项目",
        amountCents: null,
        amountLabel: "金额",
        metrics: [],
        progress: null,
        completeness: {
          archiveStatus: "pending",
          archiveLabel: "待归档确认",
          invoiceStatus: "not_required",
          invoiceLabel: "暂无需发票"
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
  await page.route(
    url => /^\/api\/approval-insights\/contract-diff\/[^/]+$/u.test(url.pathname),
    route => {
      const contractId = decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-1) ?? "");
      return route.fulfill({
        json: {
          contractId,
          hasDiff: false,
          sourceKind: "none",
          baseLabel: "",
          targetLabel: "",
          changeReason: null,
          amountDeltaCents: null,
          amountDeltaPercent: null,
          fieldDiffs: [],
          milestoneDiffs: [],
          signedChangeDiffs: []
        }
      });
    }
  );
  await page.route(
    url => /^\/api\/files\/[^/]+\/download-ticket-capability$/u.test(url.pathname),
    route =>
      route.fulfill({
        json: {
          availableActions: [],
          action: { key: "create_private_file_download_ticket", enabled: false }
        }
      })
  );
  await mockApprovalProgress(page, [
    { businessType: "contract_version", businessId: "contract-version-e2e" },
    { businessType: "contract_archive", businessId: "contract-version-e2e" },
    { businessType: "settlement", businessId: "settlement-e2e" },
    { businessType: "settlement_archive", businessId: "settlement-e2e" },
    { businessType: "payment_request", businessId: "FK-E2E-001" }
  ]);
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
  await page.route((url) => url.pathname === "/api/me/notifications", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        generatedAt: new Date().toISOString(),
        counts: { total: 0, reminder: 0, returned_or_voided: 0, overdue: 0, result: 0 },
        items: []
      })
    })
  );
  await page.route("**/api/contract-number-rules", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify([]) })
  );
  await page.route("**/api/contracts/HT-E2E-001", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        id: "HT-E2E-001",
        contractVersionId: "contract-version-e2e",
        title: "HT-E2E-001 · E2E 钢材采购合同",
        changeVersions: [],
        meta: [
          { label: "当前状态", value: "待归档确认", tone: "primary" },
          { label: "当前版本", value: "原合同 v1" },
          { label: "付款条款", value: "v1 随合同生效" },
          { label: "责任部门", value: "合同部" },
          { label: "当前处理人", value: "合同主管" },
          { label: "下一步动作", value: "确认归档", tone: "primary" }
        ],
        baseInfo: [
          { label: "项目", value: "E2E 项目" },
          { label: "相对方", value: "E2E 供应商" },
          { label: "合同金额", value: "¥1,200,000.00" }
        ],
        effectivenessSteps: [{ label: "归档确认", status: "待处理", tone: "primary" }],
        paymentTermStages: [],
        settlementBlockMessage: "合同归档确认后可发起结算。",
        settlementPayment: { summary: [], settlementRows: [], paymentRows: [], calculationNote: "" },
        archiveFiles: [
          {
            archiveRecordId: "archive-e2e",
            fileId: "file-contract-e2e",
            fileName: "E2E-盖章合同.pdf",
            mimeType: "application/pdf",
            sizeBytes: 1024,
            status: "confirmed",
            statusLabel: "已确认",
            uploadedByName: "合同员",
            createdAt: new Date().toISOString(),
            confirmedByName: "合同主管",
            confirmedAt: new Date().toISOString(),
            canDownload: true,
            disabledReason: null
          }
        ],
        approvalTimeline: [
          {
            id: "contract-approval-e2e",
            action: "approve",
            actionLabel: "审批通过",
            actorUserId: "e2e-user",
            actorName: "合同主管",
            comment: "同意",
            nodeName: "合同审批",
            roleName: "合同主管",
            createdAt: new Date().toISOString()
          }
        ],
        availableActions: [
          {
            key: "confirm_archive",
            label: "确认归档",
            kind: "primary",
            enabled: false,
            disabledReason: "需要当前处理人操作",
            requiresPassword: true
          }
        ],
        primaryAction: "confirm_archive",
        disabledReasons: ["需要当前处理人操作"],
        chainLinks: [{ label: "审计日志", to: "/audit" }]
      })
    })
  );
  await page.route("**/api/contracts/contract-version-e2e/duty-sms", route =>
    route.fulfill({ json: { notices: [] } })
  );
  await page.route("**/api/contracts/contract-version-e2e/change-eligibility", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        eligible: false,
        reason: "当前样例仅验证合同详情展示。",
        currentEffective: null,
        activeChange: null
      })
    })
  );
  await page.route("**/api/settlements/JS-E2E-001", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        id: "JS-E2E-001",
        settlementId: "settlement-e2e",
        title: "JS-E2E-001 · E2E 结算单",
        meta: [
          { label: "当前状态", value: "待归档确认", tone: "primary" },
          { label: "关联合同版本", value: "合同 v1" },
          { label: "责任部门", value: "合同部" },
          { label: "下一步动作", value: "主管确认归档", tone: "primary" }
        ],
        baseInfo: [
          { label: "结算编号", value: "JS-E2E-001" },
          { label: "关联合同", value: "HT-E2E-001 · E2E 钢材采购合同" },
          { label: "结算金额", value: "¥320,000.00" }
        ],
        effectivenessSteps: [{ label: "归档确认", status: "待处理", tone: "primary" }],
        archiveResponsibilities: ["归档由合同部主管确认"],
        paymentRules: [],
        payableCalculation: {
          items: [{ label: "剩余可申请", value: "¥256,000.00", tone: "success" }],
          note: "结算生效后可发起付款。"
        },
        paymentBlockMessage: "结算尚未生效，暂不可创建付款申请。",
        archiveFiles: [
          {
            recordId: "settlement-file-e2e",
            fileId: "file-settlement-e2e",
            fileName: "E2E-结算签认件.pdf",
            purpose: "结算签认件",
            mimeType: "application/pdf",
            sizeBytes: 2048,
            status: "uploaded",
            statusLabel: "已上传",
            uploadedByName: "合同员",
            uploadedAt: new Date().toISOString(),
            confirmedByName: null,
            confirmedAt: null,
            canDownload: true,
            disabledReason: null
          }
        ],
        approvalTimeline: [],
        availableActions: [
          {
            key: "confirm_archive",
            label: "确认归档",
            kind: "primary",
            enabled: enableSettlementArchive,
            disabledReason: "需要合同主管确认",
            requiresPassword: true
          }
        ],
        primaryAction: "confirm_archive",
        disabledReasons: ["需要合同主管确认"],
        chainLinks: [{ label: "关联合同", to: "/contracts/HT-E2E-001" }]
      })
    })
  );
  await page.route("**/api/payments/FK-E2E-001", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        id: "FK-E2E-001",
        lifecycleUpdatedAt: "2026-11-18T00:00:00Z",
        reviewApprovalContext: paymentReviewGranted() ? {
          expectedApprovalInstanceId: "payment-round-1", expectedNodeIndex: 0,
          expectedPaymentUpdatedAt: "2026-11-18T00:00:00Z", expectedApprovalUpdatedAt: "2026-11-18T00:00:00Z"
        } : null,
        title: "FK-E2E-001 · E2E 付款申请",
        meta: [
          { label: "审批状态", value: "已通过", tone: "success" },
          { label: "实付状态", value: "已批待付", tone: "warning" },
          { label: "责任部门", value: "财务部" },
          { label: "下一步动作", value: "出纳付款登记", tone: "primary" }
        ],
        baseInfo: [
          { label: "付款编号", value: "FK-E2E-001" },
          { label: "关联结算", value: "JS-E2E-001 · E2E 结算单" },
          { label: "申请金额", value: "¥256,000.00" }
        ],
        approvalSteps: [{ label: "审批通过", status: "已批待付", owner: "系统", tone: "warning" }],
        executionSteps: [{ label: "出纳付款登记", status: "待处理", owner: "出纳", tone: "primary" }],
        executionAllocations: [],
        executionCoverages: [
          {
            id: "coverage-e2e",
            executionCode: "FK-E2E-001 · 第1笔",
            paidAt: "-",
            paidAmount: "¥0.00",
            voucherName: "未上传付款凭证",
            financeRecordedAmount: "¥0.00",
            unrecordedAmount: "¥256,000.00",
            coverageStatus: "待入账"
          }
        ],
        evidenceFiles: [
          {
            recordId: "payment-file-e2e",
            fileId: "file-payment-e2e",
            fileName: "E2E-付款凭证.pdf",
            purpose: "付款凭证",
            mimeType: "application/pdf",
            sizeBytes: 4096,
            status: "archived",
            statusLabel: "已归档",
            uploadedByName: "系统",
            uploadedAt: new Date().toISOString(),
            confirmedByName: null,
            confirmedAt: null,
            canDownload: true,
            disabledReason: null
          }
        ],
        approvalTimeline: [],
        availableActions: [
          ...(paymentReviewGranted() ? [{ key: "review_approval", label: "办理审批", kind: "primary", enabled: true }] : []),
          {
            key: "record_execution",
            label: "登记实付",
            kind: "primary",
            enabled: false,
            disabledReason: "需要出纳操作",
            requiresPassword: true,
            requiresFile: true
          },
          {
            key: "download_file",
            label: "下载付款凭证",
            kind: "normal",
            enabled: true,
            requiresPassword: true
          }
        ],
        primaryAction: "record_execution",
        disabledReasons: ["需要出纳操作"],
        traceRules: ["审批通过进入已批待付", "审批通过不等于实际付款完成"],
        executionBlockMessage: "付款审批已通过，但尚未登记实际付款。",
        chainLinks: [{ label: "关联结算", to: "/settlements/JS-E2E-001" }]
      })
    })
  );
}

test("opens the workbench shell and historical takeover entry", async ({ page }) => {
  const takeoverListItem = {
    takeoverId: "takeover-1",
    contractId: "contract-takeover-1",
    contractVersionId: "contract-version-takeover-1",
    projectId: "project-1",
    projectName: "E2E 项目",
    contractNo: "HT-TAKEOVER-001",
    contractName: "E2E 历史材料合同",
    contractTypeKey: "material",
    counterparty: "历史供应商",
    amountYuan: 1000000,
    historicalSettledYuan: 600000,
    historicalPaidYuan: 300000,
    signedScanCount: 1,
    takeoverStatus: "pending_review",
    reviewComment: "预算和财务已复核历史余额",
    createdByName: "合同部张工",
    canEdit: false,
    canFinanceReview: false,
    canReview: true,
    createdAt: "2026-07-03T09:00:00.000Z",
    updatedAt: "2026-07-03T10:00:00.000Z"
  };
  const takeoverSnapshot = {
    takeover: {
      id: "takeover-1",
      projectId: "project-1",
      projectName: "E2E 项目",
      contractId: "contract-takeover-1",
      contractVersionId: "contract-version-takeover-1",
      takeoverStatus: "pending_review",
      reviewComment: null,
      historicalSettledYuan: 600000,
      historicalPaidYuan: 300000,
      financeConfirmedByName: "财务复核员",
      financeConfirmedAt: "2026-07-03T09:30:00.000Z",
      historicalInitialSettlementId: null,
      submittedAt: "2026-07-03T09:15:00.000Z",
      confirmedAt: null,
      createdAt: "2026-07-03T09:00:00.000Z",
      updatedAt: "2026-07-03T10:00:00.000Z"
    },
    contract: {
      id: "contract-takeover-1",
      code: "HT-TAKEOVER-001",
      temporaryCode: null,
      name: "E2E 历史材料合同",
      contractTypeKey: "material",
      counterparty: "历史供应商",
      companyEntityName: "建工智管公司",
      source: "historical_takeover"
    },
    version: {
      id: "contract-version-takeover-1",
      versionNo: 1,
      status: "draft",
      draftRevision: 1,
      amountCents: "100000000",
      amountYuan: "1000000.00",
      effectiveAt: null,
      taxFactsFrozenAt: null
    },
    form: {
      contractName: "E2E 历史材料合同",
      contractTypeKey: "material",
      contractRelationship: "outside",
      contractNo: "HT-TAKEOVER-001",
      signedAt: "2026-01-01",
      amountYuan: 1000000,
      invoiceType: "vat_special",
      taxRatePercent: 13,
      partyA: { name: "建工智管公司" },
      partyB: { name: "历史供应商" },
      paymentTermsText: "按月结算付款",
      extraClausesText: ""
    },
    notionBill: {
      numericProtocolVersion: 2,
      columns: [],
      rows: [
        {
          id: "row-1",
          itemName: "钢筋",
          specification: "HRB400E",
          unit: "吨",
          quantity: 250,
          unitPriceYuan: 4000,
          amountYuan: 1000000,
          taxRatePercent: 13
        }
      ]
    },
    signedScans: [
      {
        id: "scan-1",
        fileName: "E2E-历史合同扫描件.pdf",
        contentType: "application/pdf",
        sizeBytes: 102400,
        createdAt: "2026-07-03T09:05:00.000Z"
      }
    ],
    canEdit: false,
    canFinanceReview: false,
    canReview: true,
    readiness: {
      canSaveDraft: false,
      canExportBill: true,
      hasCoreFields: true,
      hasSignedScans: true,
      canSubmitReview: false,
      missingForReview: []
    }
  };

  await page.route((url) => url.pathname === "/api/me/work-items", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        generatedAt: new Date().toISOString(),
        visibleProjectCount: 1,
        queues: {
          pending: [
            {
              id: "work-item-1",
              type: "contract_takeover",
              title: "待复核历史合同",
              projectName: "E2E 项目",
              businessCode: "HT-TAKEOVER-001",
              amountText: "20 份",
              currentNode: "合同接管复核",
              stayedText: "已停留 1 天",
              nextAction: "进入接管台账",
              targetPath: "/合同管理/历史接管",
              tone: "warning"
            }
          ],
          blocked: [],
          started: []
        },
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
  await page.route((url) => url.pathname === "/api/me/notifications", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        generatedAt: new Date().toISOString(),
        counts: { total: 0, reminder: 0, returned_or_voided: 0, overdue: 0, result: 0 },
        items: []
      })
    })
  );
  await page.route("**/api/projects", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify([{ id: "project-1", code: "P-001", name: "E2E 项目" }])
    })
  );
  await page.route("**/api/projects/contract-create-options", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify([{ id: "project-1", code: "P-001", name: "E2E 项目" }])
    })
  );
  await page.route("**/api/projects/project-1/operating-profile", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ participatingCompanies: [], constructionEnterprise: null })
    })
  );
  await page.route("**/api/contract-takeovers/simple/takeover-1", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify(takeoverSnapshot) })
  );
  await page.route(
    (url) => url.pathname === "/api/contract-takeovers/simple/project-parties",
    (route) =>
      route.fulfill({
        json: {
          projectId: "project-1",
          constructionEnterprise: null,
          participatingCompanies: []
        }
      })
  );
  await page.route(
    (url) => url.pathname === "/api/contract-takeovers/simple",
    (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify([takeoverListItem]) })
  );
  await mockApprovalProgress(page, [
    { businessType: "takeover_review", businessId: "takeover-1", pending: true }
  ]);
  await loginWithMockedAuth(page, ["contract_staff", "contract_director"]);

  await expect(page.getByRole("heading", { name: "首页" })).toBeVisible();
  const desktopItems = page.locator(".jg-desktop-record-list");
  const mobileItems = page.locator(".home-item-cards");
  await expect(mobileItems).toHaveCount(0);
  await expect(desktopItems.getByText("待复核历史合同")).toBeVisible();
  await expect(desktopItems.getByText("合同接管复核")).toBeVisible();
  await expect(desktopItems.getByText("已停留 1 天")).toBeVisible();
  const desktopViewport = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(desktopItems).toHaveCount(0);
  await expect(mobileItems).toHaveCount(1);
  await expect(mobileItems.getByText("待复核历史合同")).toBeVisible();
  await expect(mobileItems).toContainText("合同接管复核");
  await expect(mobileItems).toContainText("已停留 1 天");
  await expect(mobileItems.getByRole("link", { name: "进入接管台账", exact: true })).toBeVisible();
  await page.setViewportSize(desktopViewport);
  await expect(mobileItems).toHaveCount(0);
  await expect(desktopItems).toBeVisible();

  const navigationToggle = page.getByRole("button", { name: "打开导航", exact: true });
  if (await navigationToggle.isVisible()) await navigationToggle.click();
  const businessNav = page.getByRole("navigation", { name: "业务导航", exact: true });
  const contractTakeoverLink = businessNav.getByRole("link", { name: "历史合同接管", exact: true });
  if (!(await contractTakeoverLink.isVisible())) {
    const moreToggle = businessNav.getByRole("button", { name: /更多专项与历史/ }).first();
    if (await moreToggle.isVisible()) await moreToggle.click();
  }
  await contractTakeoverLink.click();
  await expect(page.getByRole("heading", { name: "历史合同接管" })).toBeVisible();
  await expect(page.getByRole("button", { name: "新建历史合同接管" })).toBeVisible();
  await expect(page.getByText("极简两步录入 · 财务核对期初 · 主管复核归档")).toBeVisible();
  await expect(page.getByText("E2E 历史材料合同")).toBeVisible();

  await page.getByRole("button", { name: "去复核归档", exact: true }).click();
  await expect(page.getByText("复核归档前核对")).toBeVisible();
  await expect(page.getByText("财务主管（财务复核员）已于")).toBeVisible();
  await expect(page.getByText("¥600,000.00 / ¥300,000.00")).toBeVisible();

  await page.getByRole("button", { name: "复核通过并归档", exact: true }).click();
  const confirmDialog = page.locator(".t-dialog").filter({ hasText: "复核通过并归档入账" });
  await expect(confirmDialog).toBeVisible();
  await expect(confirmDialog.getByText("复核通过后将立即分配/确认合同编号、生效合同版本与清单")).toBeVisible();
});

test("core detail pages expose flow summaries, actions, files, and timelines", async ({ page }) => {
  await routeCoreDetailMocks(page);
  await loginWithMockedAuth(page, [
    "chairman",
    "general_manager",
    "project_manager",
    "contract_director",
    "contract_staff",
    "finance_director",
    "finance_staff"
  ]);
  await expect(page.getByRole("heading", { name: "首页" })).toBeVisible();

  await page.goto("/contracts/HT-E2E-001");
  await expect(page.getByRole("heading", { name: "E2E 钢材采购合同" })).toBeVisible();
  await expectApprovalProgressLoaded(page);
  await expect(page.locator(".business-detail-header")).toContainText("¥1,200,000.00");
  await expect(page.locator(".business-detail-header")).toContainText("确认归档");
  await expect(page.locator(".detail-navigation").getByText("流程办理", { exact: true })).toHaveCount(0);
  await expect(page.getByText("当前不可办理原因")).toHaveCount(0);
  await page.locator(".detail-navigation").getByText("凭证资料", { exact: true }).click();
  await expect(page.locator(".evidence-main").getByText("E2E-盖章合同.pdf", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "内联文件画廊" }).getByText("E2E-盖章合同.pdf", { exact: true })).toBeVisible();

  await page.goto("/settlements/JS-E2E-001");
  await expect(page.getByRole("heading", { name: "E2E 结算单" })).toBeVisible();
  await expectApprovalProgressLoaded(page);
  await expect(page.locator(".business-detail-header").filter({ hasText: "主管确认归档" })).toBeVisible();
  await expect(page.getByText("剩余可申请")).toBeVisible();
  await expect(page.locator(".detail-navigation").getByText("结算详情与归档", { exact: true })).toBeVisible();
  await expect(page.locator(".detail-navigation").getByText("关联付款与业务单据", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "结算附件与凭证资料" }).getByText("E2E-结算签认件.pdf", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("region", { name: "内联文件画廊" }).getByText("E2E-结算签认件.pdf", { exact: true })).toBeVisible();

  await page.goto("/payments/FK-E2E-001");
  await expect(page.getByRole("heading", { name: "E2E 付款申请" })).toBeVisible();
  await expectApprovalProgressLoaded(page);
  await expect(page.locator(".business-detail-header").filter({ hasText: "出纳付款登记" })).toBeVisible();
  await expect(page.locator(".detail-navigation").getByText("付款详情与办理", { exact: true })).toBeVisible();
  await expect(page.locator(".detail-navigation").getByText("实付与关联记录", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "付款依据与凭证附件" }).getByText("E2E-付款凭证.pdf", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("region", { name: "内联文件画廊" }).getByText("E2E-付款凭证.pdf", { exact: true })).toBeVisible();
  await page.locator(".detail-navigation").getByText("实付与关联记录", { exact: true }).click();
  await expect(page.getByRole("region", { name: "关联单据与审计" })).toBeVisible();
});

test("RC-06 mocked contract detail remains operable on the configured mobile project", async ({
  browserName,
  page
}) => {
  test.skip(browserName !== "webkit", "mobile contract runs in the WebKit project");
  expect(browserName).toBe("webkit");
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await routeCoreDetailMocks(page);
  await loginWithMockedAuth(page, ["contract_staff"]);
  await expect(page.getByRole("heading", { name: "首页" })).toBeVisible();
  await page.goto("/contracts/HT-E2E-001");

  expect(await page.evaluate(() => ({
    height: window.innerHeight,
    width: window.innerWidth
  }))).toEqual({ height: 844, width: 390 });
  await expect(page).toHaveTitle(/建工智管/u);
  await expect(page.locator("#main-content")).not.toBeEmpty();
  await expect(page.getByRole("heading", { name: "E2E 钢材采购合同" })).toBeVisible();
  await expect(page.locator(".business-detail-header")).toContainText("确认归档");
  await page.locator(".detail-navigation").getByText("凭证资料", { exact: true }).click();
  await expect(page.locator(".evidence-main").getByText("E2E-盖章合同.pdf", { exact: true })).toBeVisible();
  await expectApprovalProgressLoaded(page);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

function createMinimalPdfBuffer(): Buffer {
  const header = "%PDF-1.4\n";
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R >>\nendobj\n",
    "4 0 obj\n<< /Length 0 >>\nstream\n\nendstream\nendobj\n"
  ];
  let body = header;
  const offsets: number[] = [];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, "utf8"));
    body += obj;
  }
  const xrefOffset = Buffer.byteLength(body, "utf8");
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    xref += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(body + xref + trailer, "utf8");
}

async function routeMobileExpenseClaimOverlayMocks(page: Page) {
  const claimId = "expense-claim-mobile-e2e";
  const approvalInstanceId = "approval-inst-mobile-e2e";
  const pdfBuffer = createMinimalPdfBuffer();

  await routeCoreDetailMocks(page);
  await mockApprovalProgress(page, [
    { businessType: "expense_claim", businessId: claimId, pending: true }
  ]);
  await mockRead(page, `/api/expense-claims/${claimId}/capability`, {
    claimId,
    availableActions: []
  });
  await mockRead(page, `/api/expense-claims/${claimId}/duty-sms`, { notices: [] });
  await mockRead(page, `/api/expense-claims/${claimId}`, {
    id: claimId,
    code: "BX-20261225-001",
    claimType: "reimbursement",
    status: "approval_pending",
    projectId: "project-1",
    project: { id: "project-1", code: "JGXM-001", name: "E2E 移动端测试项目" },
    companyEntityNameSnapshot: "建工智管有限公司",
    paymentSubjectCompanyEntityId: "company-1",
    paymentSubjectNameSnapshot: "建工智管有限公司",
    paymentSubjectAdjustmentReason: null,
    paymentSubjectAdjustedAt: null,
    paymentSubjectAdjustedByUserId: null,
    paymentSubjectAdjustedByRoleKey: null,
    paymentSubjectCompanyEntities: [{ id: "company-1", name: "建工智管有限公司" }],
    paymentSubjectPermissions: { canAdjust: false },
    applicantNameSnapshot: "E2E 用户",
    applicantPhoneSnapshot: "13900000000",
    handledByNameSnapshot: "E2E 用户",
    proxyReason: null,
    factWitnessNameSnapshot: null,
    reason: "手机端审批单预览与弹窗防遮挡回归样例",
    requestedAmountCents: "123456",
    requestedAmountYuan: "1234.56",
    loanOffsetAmountCents: "0",
    companyPayableAmountCents: "123456",
    fundedAmountCents: "0",
    paymentMethod: null,
    payeeNameSnapshot: "E2E 用户",
    payeeAccountNameSnapshot: null,
    payeeBankNameSnapshot: null,
    payeeBankAccountSnapshot: null,
    loanExpectedClearanceAt: null,
    submittedAt: "2026-12-25T08:00:00.000Z",
    approvedAt: null,
    updatedAt: "2026-12-25T08:05:00.000Z",
    approvalInstanceId,
    canWithdrawApproval: true,
    approval: {
      approvalInstanceId,
      currentNodeName: "项目经理审批",
      canReview: false,
      requiresSelfReviewConfirmation: false
    },
    attachmentPermissions: { canAppendEvidence: false },
    fundsPermissions: {
      canRecordPayment: false,
      canRecordReimbursementPayment: false,
      canGenerateFinalPaymentPdf: false,
      canGenerateLoanFinalDisbursementPdf: false
    },
    paymentExecutions: [],
    finalPaymentPdf: null,
    attachments: [],
    lines: [
      {
        id: "line-mobile-1",
        sortOrder: 1,
        expenseCategory: "交通费",
        occurredOn: "2026-12-25T00:00:00.000Z",
        purpose: "项目现场巡检交通费",
        receiptCount: 1,
        amountCents: "123456",
        amountYuan: "1234.56",
        evidenceType: "invoice",
        noEvidenceReason: null,
        remark: null
      }
    ]
  });
  await page.route(
    (url) => url.pathname === `/api/approval-forms/expense_claim/${claimId}/capability`,
    (route) => route.fulfill({ json: { available: true, incomplete: true } })
  );
  await page.route(
    (url) => url.pathname === `/api/approval-forms/expense_claim/${claimId}/download`,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/pdf",
        headers: {
          "Content-Disposition": "inline; filename*=UTF-8''%E5%AE%A1%E6%89%B9%E5%8D%95-BX-20261225-001.pdf"
        },
        body: pdfBuffer
      })
  );
}

test("@webkit-mobile expense claim PDF preview attaches to body and keeps top actions unoccluded", async ({
  browserName,
  page
}) => {
  test.skip(browserName !== "webkit", "mobile overlay regression runs in the WebKit mobile project");
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await routeMobileExpenseClaimOverlayMocks(page);
  await loginWithMockedAuth(page, ["employee"]);
  await expect(page.getByRole("heading", { name: "首页" })).toBeVisible();

  await page.goto("/费用与报销/expense-claim-mobile-e2e");
  expect(await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))).toEqual({
    width: 390,
    height: 844
  });
  await expect(page.getByRole("heading", { name: "费用报销" })).toBeVisible();
  await expectNoDocumentHorizontalOverflow(page);

  await expect(
    page.locator(".jg-detail-header").getByRole("button", { name: "预览当前审批单（审批中）", exact: true })
  ).toHaveCount(0);
  const previewTrigger = page
    .getByRole("region", { name: "完整审批进度", exact: true })
    .getByRole("button", { name: "预览当前审批单（审批中）", exact: true });
  await previewTrigger.scrollIntoViewIfNeeded();
  await expect(previewTrigger).toBeVisible();
  await previewTrigger.click();

  const previewDialog = page.getByRole("dialog", { name: "审批单在线预览" });
  await expect(previewDialog).toBeVisible();
  await expect(previewDialog.getByRole("img", { name: "审批单 第 1 页" })).toBeVisible();

  // 关键防线 1：全屏 PDF 预览弹窗必须直接挂在 document.body 下，杜绝 iOS WKChildScrollView 裁切
  await assertDialogAttachedToBody(page, previewDialog);

  // 关键防线 2：手机端精简 PDF 工具栏（隐藏失效的 blob 新标签页阅读与桌面打印），顶部「关闭预览」「下载 PDF」上/中/下命中点均不得被 .header / .mobile-bottom 遮挡
  const closePreviewBtn = previewDialog.getByRole("button", { name: "关闭预览", exact: true });
  const openNewTabBtn = previewDialog.getByRole("button", { name: "新标签页阅读", exact: true });
  const printBtn = previewDialog.getByRole("button", { name: "打印", exact: true });
  const downloadPdfBtn = previewDialog.getByRole("button", { name: "下载 PDF", exact: true });
  await expect(openNewTabBtn).toHaveCount(0);
  await expect(printBtn).toHaveCount(0);
  await assertInteractiveTargetsNotOccludedByMobileChrome(page, [
    closePreviewBtn,
    downloadPdfBtn
  ]);

  await closePreviewBtn.click();
  await expect(previewDialog).toBeHidden();
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("@webkit-mobile expense claim business confirm dialog attaches to body without chrome occlusion", async ({
  browserName,
  page
}) => {
  test.skip(browserName !== "webkit", "mobile overlay regression runs in the WebKit mobile project");
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await routeMobileExpenseClaimOverlayMocks(page);
  await loginWithMockedAuth(page, ["employee"]);
  await expect(page.getByRole("heading", { name: "首页" })).toBeVisible();

  await page.goto("/费用与报销/expense-claim-mobile-e2e");
  await expect(page.getByRole("heading", { name: "费用报销" })).toBeVisible();

  const withdrawTrigger = page.getByRole("button", { name: "撤回审批", exact: true });
  await expect(withdrawTrigger).toBeVisible();
  await withdrawTrigger.click();

  const withdrawDialog = page.locator(".t-dialog").filter({ hasText: "确认撤回审批" });
  await expect(withdrawDialog).toBeVisible();

  // 校验业务确认弹窗直接挂在 document.body 下，且「继续审批」「确认撤回」按钮不被顶/底栏挡住
  await assertDialogAttachedToBody(page, withdrawDialog);
  const keepApprovingBtn = withdrawDialog.getByRole("button", { name: "继续审批", exact: true });
  const confirmWithdrawBtn = withdrawDialog.getByRole("button", { name: "确认撤回", exact: true });
  await assertInteractiveTargetsNotOccludedByMobileChrome(page, [keepApprovingBtn, confirmWithdrawBtn]);

  await keepApprovingBtn.click();
  await expect(withdrawDialog).toBeHidden();
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("settlement and payment detail failures do not show static samples", async ({ page }) => {
  const phone = process.env.E2E_LIMITED_PHONE;
  const password = process.env.E2E_LIMITED_PASSWORD;
  test.skip(!phone || !password, "Set E2E_LIMITED_PHONE/E2E_LIMITED_PASSWORD for detail permission checks");
  if (!phone || !password) return;

  await page.goto("/login");
  await page.getByPlaceholder("请输入手机号").fill(phone);
  await page.getByPlaceholder("请输入密码").fill(password);
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page.getByRole("heading", { name: "首页" })).toBeVisible();

  await page.goto("/结算管理/not-found");
  await expect(page.getByText("结算详情读取失败").first()).toBeVisible();
  await expect(page.getByText("JS-2026-018 · 5月材料结算单")).toHaveCount(0);

  await page.goto("/付款管理/not-found");
  await expect(page.getByText("付款详情读取失败").first()).toBeVisible();
  await expect(page.getByText("FK-2026-006 · 5月材料结算付款申请")).toHaveCount(0);
});

test("temporary-password account is forced through password change when configured", async ({ page }) => {
  const phone = process.env.E2E_TEMP_PHONE;
  const tempPassword = process.env.E2E_TEMP_PASSWORD;
  const newPassword = process.env.E2E_NEW_PASSWORD;
  test.skip(!phone || !tempPassword || !newPassword, "Set E2E_TEMP_PHONE/E2E_TEMP_PASSWORD/E2E_NEW_PASSWORD");
  if (!phone || !tempPassword || !newPassword) return;

  await page.goto("/login");
  await page.getByPlaceholder("请输入手机号").fill(phone);
  await page.getByPlaceholder("请输入密码").fill(tempPassword);
  await page.getByRole("button", { name: "登录" }).click();

  await expect(page).toHaveURL(/change-password/);
  await page.getByPlaceholder("请输入当前密码").fill(tempPassword);
  await page.getByPlaceholder("至少 8 位").fill(newPassword);
  await page.getByPlaceholder("请再次输入新密码").fill(newPassword);
  await page.getByRole("button", { name: "保存新密码" }).click();

  await expect(page.getByRole("heading", { name: "首页" })).toBeVisible();
});

test("real notifications bell displays 4 alert categories, tracks unread badge, and opens target route in new tab", async ({ page }) => {
  const startsNarrow = page.viewportSize()!.width <= 720;
  const ordinaryPendingTodo = {
    id: "approval:e2e-ordinary-todo", type: "approval", title: "普通待审采购", businessCode: "CG-TODO-001",
    projectName: "合成项目", amountText: "待确定", currentNode: "项目经理审批", stayedText: "",
    nextAction: "处理审批", targetPath: "/审批中心", tone: "warning"
  };
  let notificationItems = [
    {
      id: "reminder:pay-e2e-1",
      category: "reminder",
      categoryLabel: "催办",
      title: "工程进度款人工催办",
      summary: "请尽快完成本次进度款审批",
      actorName: "王经理",
      eventAt: "2026-12-30T02:00:00.000Z",
      targetPath: "/审批中心",
      actionLabel: "去审批",
      businessType: "payment",
      businessCode: "FK-E2E-001",
      projectName: "合成项目"
    },
    {
      id: "returned:ht-e2e-2",
      category: "returned_or_voided",
      categoryLabel: "退回作废",
      title: "采购合同已退回修改",
      summary: "退回原因：请补充付款比例",
      actorName: "张主管",
      eventAt: "2026-12-30T01:30:00.000Z",
      targetPath: "/审批中心",
      actionLabel: "去修改",
      businessType: "contract",
      businessCode: "HT-E2E-002",
      projectName: "合成项目"
    },
    {
      id: "overdue:bx-e2e-3",
      category: "overdue",
      categoryLabel: "超期",
      title: "零星费用审批已超期",
      summary: "当前节点已停留 30 小时",
      actorName: null,
      eventAt: "2026-12-29T18:00:00.000Z",
      targetPath: "/审批中心",
      actionLabel: "去处理",
      businessType: "expense_claim",
      businessCode: "BX-E2E-003",
      projectName: "合成项目"
    },
    {
      id: "result:ht-e2e-4",
      category: "result",
      categoryLabel: "审批结果",
      title: "零星采购申请已通过",
      summary: "终审已通过，可继续办理采购与付款",
      actorName: "陈总",
      eventAt: "2026-12-29T10:00:00.000Z",
      targetPath: "/审批中心",
      actionLabel: "查看结果",
      businessType: "spot_procurement",
      businessCode: "CG-E2E-004",
      projectName: "合成项目"
    }
  ];
  const buildNotificationsJson = () => ({
    generatedAt: "2026-12-30T02:05:00.000Z",
    counts: {
      total: notificationItems.length,
      reminder: notificationItems.filter((item) => item.category === "reminder").length,
      returned_or_voided: notificationItems.filter((item) => item.category === "returned_or_voided").length,
      overdue: notificationItems.filter((item) => item.category === "overdue").length,
      result: notificationItems.filter((item) => item.category === "result").length
    },
    items: notificationItems
  });
  const context = page.context();
  await context.route(/^https?:\/\/[^/]+\/api\//u, route => route.fulfill({ json: {} }));
  await context.route((url) => url.pathname === "/api/me/work-items", route =>
    route.fulfill({ json: {
      queues: { pending: [ordinaryPendingTodo], blocked: [], started: [], drafts: [] },
      queueMeta: { pending: { total: 1, returned: 1, truncated: false } },
      navBadgeCounts: { "/审批中心": 1 },
      approvalCenter: { pendingApproval: [ordinaryPendingTodo], startedByMe: [], handledByMe: [], delegatedToMe: [], overdueReminder: [] }
    } })
  );
  await context.route((url) => url.pathname === "/api/me/notifications", route =>
    route.fulfill({ json: buildNotificationsJson() })
  );
  await page.clock.install();
  await page.addInitScript(() => localStorage.setItem("jiangkong-web-admin-auth", JSON.stringify({
    accessToken: "mock-notices-access", refreshToken: "mock-notices-refresh",
    user: { id: "mock-notices", name: "合成账号", phone: null, mustChangePassword: false, roleKeys: ["project_manager"], globalRoleKeys: [] }
  })));
  await page.goto("/首页");
  const area = page.getByRole("region", { name: "消息通知" });
  const noticePanel = page.getByRole("dialog", { name: "消息通知列表" });
  const initialToggle = area.getByRole("button", { name: "消息通知，4 条未读" });
  await expect(initialToggle).toBeVisible();
  await expect(area).toHaveCSS("position", "relative");
  await initialToggle.click();
  await expect(noticePanel).toBeVisible();
  await expect(noticePanel.getByRole("heading", { name: "消息通知" })).toBeVisible();
  await expect(noticePanel.getByRole("button", { name: "全部标为已读" })).toBeVisible();
  await expect(noticePanel.getByText("CG-TODO-001")).toHaveCount(0);

  // Filter by category tab (TDesign <t-tabs> renders .t-tabs__nav-item without role="tab")
  await noticePanel.locator(".t-tabs__nav-item").filter({ hasText: "退回作废" }).click();
  await expect(noticePanel.getByRole("link", { name: /HT-E2E-002/u })).toBeVisible();
  await expect(noticePanel.getByRole("link", { name: /FK-E2E-001/u })).toHaveCount(0);
  await noticePanel.locator(".t-tabs__nav-item").filter({ hasText: "全部" }).click();

  if (!startsNarrow) await page.setViewportSize({ width: 390, height: 844 });
  await expect(area).toHaveCSS("position", "relative");

  // Click single notification -> opens in new tab and decrements unread count 4 -> 3
  const [noticeTab] = await Promise.all([
    context.waitForEvent("page"),
    noticePanel.getByRole("link", { name: /FK-E2E-001/u }).click()
  ]);
  await expect(noticeTab).toHaveURL(/%E5%AE%A1%E6%89%B9%E4%B8%AD%E5%BF%83/u);
  await noticeTab.close();
  await expect(area.getByRole("button", { name: "消息通知，3 条未读" })).toBeVisible();

  // Mark all remaining read -> badge clears and survives reload
  await area.getByRole("button", { name: "消息通知，3 条未读" }).click();
  await expect(noticePanel).toBeVisible();
  await noticePanel.getByRole("button", { name: "全部标为已读" }).click();
  await expect(area.getByRole("button", { name: "消息通知，暂无未读" })).toBeVisible();

  await page.reload();
  await expect(area.getByRole("button", { name: "消息通知，暂无未读" })).toBeVisible();

  // Empty notifications state still guides to home even when ordinary pending work items exist
  notificationItems = [];
  await page.clock.fastForward(31_000);
  await area.getByRole("button", { name: "消息通知，暂无未读" }).click();
  await expect(noticePanel.getByText("暂无新消息通知")).toBeVisible();
  await expect(noticePanel.getByRole("button", { name: "前往首页" })).toBeVisible();
});

test("settlement duty SMS shows manual retry only after an explicit failure", async ({ page }) => {
  await page.route(/^https?:\/\/[^/]+\/api\//u, route => route.fulfill({ json: {} }));
  await routeCoreDetailMocks(page, true);
  const failed = { attemptId: "a".repeat(64), status: "failed", canRetry: true };
  const unknown = { attemptId: "b".repeat(64), status: "unknown", canRetry: false };
  let notice = failed;
  const attempts: string[] = [];
  await page.route("**/api/settlements/settlement-e2e/duty-sms", route => route.fulfill({ json: { notice } }));
  await page.route("**/api/settlements/settlement-e2e/duty-sms/retry", route => {
    attempts.push(route.request().postDataJSON().attemptId);
    notice = unknown;
    return route.fulfill({ status: 201, json: unknown });
  });
  await page.addInitScript(() => localStorage.setItem("jiangkong-web-admin-auth", JSON.stringify({
    accessToken: "mock-duty-sms-access", refreshToken: "mock-duty-sms-refresh",
    user: { id: "mock-duty-sms", name: "合成主管", phone: null, mustChangePassword: false,
      roleKeys: ["contract_director"], globalRoleKeys: [] }
  })));
  await page.goto("/结算管理/JS-E2E-001");
  const panel = page.getByRole("region", { name: "待办短信" });
  await expect(panel.getByText("发送失败", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "重新发送" }).click();
  await expect(panel.getByText("发送结果待确认", { exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: "重新发送" })).toHaveCount(0);
  await panel.getByRole("button", { name: "刷新短信状态" }).click();
  await expect(panel.getByText("发送结果待确认", { exact: true })).toBeVisible();
  expect(attempts).toEqual([failed.attemptId]);
});

test("real notifications bell polls new alerts and isolates read state across accounts", async ({ page }) => {
  const makeNotification = (n: number, category: "reminder" | "returned_or_voided" | "overdue" | "result" = "reminder") => ({
    id: `${category}:notice-${n}`,
    category,
    categoryLabel: category === "reminder" ? "催办" : category === "returned_or_voided" ? "退回作废" : category === "overdue" ? "超期" : "审批结果",
    title: `业务通知 #${n}`,
    summary: `测试站内提醒内容 ${n}`,
    actorName: "合成主管",
    eventAt: "2026-12-30T02:00:00.000Z",
    targetPath: "/审批中心",
    actionLabel: "去查看",
    businessType: "payment",
    businessCode: `NT-INDEX-${n}`,
    projectName: "合成项目"
  });
  let items = [makeNotification(1, "reminder")];
  let notificationsAuthorization: string | undefined;
  await page.route(/^https?:\/\/[^/]+\/api\//u, route => route.fulfill({ json: {} }));
  await page.route((url) => url.pathname === "/api/me/work-items", route =>
    route.fulfill({ json: {
      queues: { pending: [], blocked: [], started: [], drafts: [] },
      queueMeta: { pending: { total: 0, returned: 0, truncated: false } },
      approvalCenter: { pendingApproval: [], startedByMe: [], handledByMe: [], delegatedToMe: [], overdueReminder: [] }
    } })
  );
  await page.route((url) => url.pathname === "/api/me/notifications", route => {
    notificationsAuthorization = route.request().headers().authorization;
    return route.fulfill({ json: {
      generatedAt: "2026-12-30T02:00:00.000Z",
      counts: {
        total: items.length,
        reminder: items.filter((item) => item.category === "reminder").length,
        returned_or_voided: items.filter((item) => item.category === "returned_or_voided").length,
        overdue: items.filter((item) => item.category === "overdue").length,
        result: items.filter((item) => item.category === "result").length
      },
      items
    } });
  });
  await page.clock.install();
  await page.addInitScript(() => {
    if (localStorage.getItem("jiangkong-web-admin-auth")) return;
    localStorage.setItem("jiangkong-web-admin-auth", JSON.stringify({
      accessToken: "mock-notice-index-access", refreshToken: "mock-notice-index-refresh",
      user: { id: "mock-notice-index", name: "合成账号", phone: null, mustChangePassword: false, roleKeys: ["project_manager"], globalRoleKeys: [] }
    }));
  });
  await page.goto("/首页");
  const area = page.getByRole("region", { name: "消息通知" });
  const noticePanel = page.getByRole("dialog", { name: "消息通知列表" });
  await area.getByRole("button", { name: "消息通知，1 条未读" }).click();
  await expect(noticePanel).toBeVisible();
  await expect(noticePanel.getByRole("link", { name: /NT-INDEX-1$/u })).toBeVisible();
  await noticePanel.getByRole("button", { name: "全部标为已读" }).click();
  await expect(area.getByRole("button", { name: "消息通知，暂无未读" })).toBeVisible();

  // Polling 30s later delivers a new notification -> only the newly arrived item counts as unread
  items = [makeNotification(2, "result"), makeNotification(1, "reminder")];
  await page.clock.fastForward(31_000);
  await expect(area.getByRole("button", { name: "消息通知，1 条未读" })).toBeVisible();

  // A different account on the same browser sees both notifications as unread independently
  const firstAccount = await page.evaluate(() => {
    const key = "jiangkong-web-admin-auth";
    const original = localStorage.getItem(key)!;
    const second = JSON.parse(original);
    second.accessToken = "mock-notice-second-access";
    second.user = { ...second.user, id: "mock-notice-second", name: "第二合成账号" };
    localStorage.setItem(key, JSON.stringify(second));
    return original;
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(area).toHaveCSS("position", "relative");
  await expect.poll(() => notificationsAuthorization).toBe("Bearer mock-notice-second-access");
  await area.getByRole("button", { name: "消息通知，2 条未读" }).click();
  await expect(noticePanel).toBeVisible();
  await noticePanel.getByRole("button", { name: "全部标为已读" }).click();
  await expect(area.getByRole("button", { name: "消息通知，暂无未读" })).toBeVisible();

  // Switching back to the first account retains its independent read state (notice-1 read, notice-2 unread)
  await page.evaluate(session => localStorage.setItem("jiangkong-web-admin-auth", session), firstAccount);
  await page.reload();
  await expect.poll(() => notificationsAuthorization).toBe("Bearer mock-notice-index-access");
  await expect(area.getByRole("button", { name: "消息通知，1 条未读" })).toBeVisible();
});

test("registered payment shows SMS retry only for the selected authorized failed attempt", async ({ page }) => {
  const paymentId = "FK-E2E-001";
  const work = { paymentId, code: "FK-E2E-001", projectId: "synthetic-project", paidAmountCents: "4000",
    remainingAmountCents: "6000", expectedPaymentUpdatedAt: "2026-11-18T10:00:00Z" };
  let authorized = true;
  let reads = 0;
  let notice = { attemptId: "registered-original", status: "unknown", canRetry: true };
  const retries: unknown[] = [];
  const unexpected: string[] = [];
  const routePath = `/api/payment-executions/${paymentId}`;
  const match = (path: string) => (url: URL) => url.pathname === path;
  await page.addInitScript(() => localStorage.setItem("jiangkong-web-admin-auth", JSON.stringify({
    accessToken: "registered-sms-test", refreshToken: "registered-sms-test",
    user: { id: "finance-sms", name: "合成财务员", phone: null, mustChangePassword: false, roleKeys: ["finance_staff"], globalRoleKeys: ["finance_staff"] }
  })));
  await page.route(url => url.pathname.startsWith("/api/"), route => {
    unexpected.push(new URL(route.request().url()).pathname);
    return route.abort();
  });
  await routeCoreDetailMocks(page);
  await page.route(match(`/api/payments/${paymentId}`), route => route.fulfill({
    json: {
      id: paymentId,
      paymentId,
      lifecycleUpdatedAt: "2026-11-18T10:00:00Z",
      title: `${paymentId} · E2E 付款申请`,
      meta: [
        { label: "审批状态", value: "已通过", tone: "success" },
        { label: "实付状态", value: "部分付款", tone: "warning" }
      ],
      baseInfo: [
        { label: "付款编号", value: paymentId },
        { label: "申请金额", value: "¥100.00" }
      ],
      approvalSteps: [{ label: "审批通过", status: "已批待付", owner: "系统", tone: "warning" }],
      executionSteps: [{ label: "出纳付款登记", status: "待处理", owner: "出纳", tone: "primary" }],
      executionAllocations: [],
      executionCoverages: [],
      evidenceFiles: [],
      approvalTimeline: [],
      availableActions: [],
      primaryAction: null,
      disabledReasons: [],
      chainLinks: [],
      registeredExecutionCapability: { supportedDomain: true, allowedActor: true }
    }
  }));
  await page.route(match("/api/approval-delegations/user-options"), route => route.fulfill({ json: [] }));
  await page.route(match("/api/fund-accounts"), route => route.fulfill({ json: { accounts: [], projects: [], notice: "" } }));
  await page.route(match("/api/fund-accounts/tab-badges"), route => route.fulfill({
    json: {
      offlineBackfills: { pending: 0, returned: 0 },
      cashReturns: { pending: 0, returned: 0 },
      advances: { pending: 0, returned: 0 },
      nonOpIncomes: { pending: 0, returned: 0 },
      companyPoolReceipts: { pending: 0, returned: 0 },
      legacyDebtOffsets: { pending: 0 },
      principalBackfills: { pending: 0, returned: 0 },
      bankFees: { pending: 0, returned: 0 }
    }
  }));
  await page.route(match(`/api/payment-financial/payments/${paymentId}/refunds/capability`), route => route.fulfill({
    json: {
      paymentId,
      canRecordRefund: false,
      canRequestCorrection: false,
      executions: [],
      companyAccounts: []
    }
  }));
  await page.route(match(`/api/payment-financial/payments/${paymentId}/corrections`), route => route.fulfill({
    json: { paymentId, items: [] }
  }));
  await page.route(match("/api/payment-executions/work-items"), route => route.fulfill({ json: { items: [work] } }));
  await page.route(match("/api/payment-executions/recorded-items"), route => route.fulfill({ json: { items: [] } }));
  await page.route(match(routePath + "/registration-options"), route => route.fulfill({ json: {
    ...work, canRegisterPayment: authorized, accounts: [], contractHistoryBasis: { required: false, fingerprint: "none", records: [] }
  } }));
  await page.route(match(`/api/payments/${paymentId}/outbound-loan-offset-options`), route => route.fulfill({ json: {
    paymentRequestId: paymentId,
    paymentCode: work.code,
    paymentRemainingCents: work.remainingAmountCents,
    paymentRemainingYuan: "60.0000",
    paymentCounterpartyName: "",
    paymentCounterpartyId: null,
    paymentCompanyEntityId: null,
    canConfirmCrossPartyOffset: false,
    samePartyMatches: [],
    candidates: []
  } }));
  await page.route(match(routePath + "/duty-sms"), route => {
    reads++;
    return route.fulfill({ json: { notice } });
  });
  await page.route(match(routePath + "/duty-sms/retry"), route => {
    retries.push(route.request().postDataJSON());
    return route.fulfill({ json: { attemptId: "registered-successor", status: "queued", canRetry: false } });
  });
  await page.goto(`/付款管理/${paymentId}?tab=execution`);
  const open = page.getByRole("button", { name: "办理实付登记", exact: true });
  await open.click();
  const panel = page.getByRole("region", { name: "待办短信" });
  const retry = panel.getByRole("button", { name: "重新发送" });
  const refresh = panel.getByRole("button", { name: "刷新短信状态" });
  await expect(panel).toContainText("发送结果待确认");
  await expect(retry).toHaveCount(0);
  notice = { ...notice, status: "accepted" };
  await refresh.click();
  await expect(panel).toContainText("短信已发出，待对方接收确认");
  await expect(retry).toHaveCount(0);
  notice = { ...notice, status: "failed", canRetry: false };
  await refresh.click();
  await expect(panel).toContainText("发送失败");
  await expect(retry).toHaveCount(0);
  expect(retries).toEqual([]);
  notice = { ...notice, canRetry: true };
  await refresh.click();
  await retry.click();
  await expect(panel).toContainText("等待发送");
  expect(retries).toEqual([{ attemptId: "registered-original" }]);
  authorized = false;
  const beforeReload = reads;
  await page.reload();
  await open.click();
  await expect(page.getByRole("region", { name: "实际付款登记" })).toBeVisible();
  await expect(panel).toHaveCount(0);
  expect(reads).toBe(beforeReload);
  expect(unexpected).toEqual([]);
});

test("contract detail retries one current duty while preserving the other notices", async ({ page }) => {
  const unexpectedApi: string[] = [];
  await page.route(url => url.pathname.startsWith("/api/"), async route => {
    const path = new URL(route.request().url()).pathname;
    unexpectedApi.push(path);
    await route.fulfill({ json: {} });
  });
  await routeCoreDetailMocks(page);
  const duties = [
    { attemptId: "approval-original", dutyName: "财务复核", status: "failed", canRetry: true },
    { attemptId: "seal-uncertain", dutyName: "确认已盖章", status: "unknown", canRetry: true },
    { attemptId: "other-approved", dutyName: "部门审批", status: "accepted", canRetry: true },
    { attemptId: "archive-revoked", dutyName: "归档复核", status: "failed", canRetry: false }
  ];
  const retries: unknown[] = [];
  let currentDuties = duties;
  await page.route("**/api/contracts/contract-version-e2e/duty-sms", route =>
    route.fulfill({ json: { notices: currentDuties } })
  );
  await page.route("**/api/contracts/contract-version-e2e/duty-sms/retry", route => {
    retries.push(route.request().postDataJSON());
    const queued = { ...duties[0], attemptId: "approval-retry", status: "queued", canRetry: false };
    currentDuties = [queued, ...duties.slice(1)];
    return route.fulfill({ status: 201, json: queued });
  });

  await loginWithMockedAuth(page, ["contract_staff"]);
  await expect(page.getByRole("heading", { name: "首页" })).toBeVisible();
  await page.goto("/合同管理/HT-E2E-001");
  const panel = page.getByRole("region", { name: "合同待办短信" });
  await expect(panel.getByRole("listitem")).toHaveCount(4);
  await expect(panel.getByRole("button", { name: "重新发送" })).toHaveCount(1);
  await panel.getByRole("listitem").filter({ hasText: "财务复核" }).getByRole("button", { name: "重新发送" }).click();
  await expect(panel.getByRole("listitem").filter({ hasText: "财务复核" })).toContainText("等待发送");
  await expect(panel.getByRole("listitem").filter({ hasText: "确认已盖章" })).toContainText("发送结果待确认");
  await expect(panel.getByRole("listitem").filter({ hasText: "部门审批" })).toContainText("短信已发出");
  expect(retries).toEqual([{ attemptId: "approval-original" }]);
  currentDuties = [];
  await panel.getByRole("button", { name: "刷新短信状态" }).click();
  await expect(panel).toHaveCount(0);
  expect(unexpectedApi).toEqual([]);
});

test("contract detail shows clear workday digest SMS copy without retry button on desktop and mobile", async ({ page }) => {
  const unexpectedApi: string[] = [];
  await page.route(url => url.pathname.startsWith("/api/"), async route => {
    const path = new URL(route.request().url()).pathname;
    unexpectedApi.push(path);
    await route.fulfill({ json: {} });
  });
  await routeCoreDetailMocks(page);
  await page.route("**/api/contracts/contract-version-e2e/duty-sms", route =>
    route.fulfill({
      json: {
        configured: true,
        notices: [
          {
            attemptId: "digest-approval",
            dutyName: "合同部主管审批",
            status: "queued",
            deliveryMode: "digest",
            nextDigestAt: "2026-12-07T01:30:00.000Z",
            canRetry: false
          },
          {
            attemptId: "reject-failed",
            dutyName: "退回修改通知",
            status: "failed",
            deliveryMode: "immediate",
            canRetry: true
          }
        ]
      }
    })
  );

  await loginWithMockedAuth(page, ["contract_staff"]);
  await expect(page.getByRole("heading", { name: "首页" })).toBeVisible();
  await page.goto("/合同管理/HT-E2E-001");
  const panel = page.getByRole("region", { name: "合同待办短信" });
  const digestItem = panel.getByRole("listitem").filter({ hasText: "合同部主管审批" });
  await expect(digestItem).toContainText("已加入工作日 09:30 / 14:30 定时汇总提醒，急件可点短信催办（下一次汇总：12月7日 09:30）");
  await expect(digestItem).not.toContainText("等待发送");
  await expect(digestItem.getByRole("button", { name: "重新发送" })).toHaveCount(0);

  const failedItem = panel.getByRole("listitem").filter({ hasText: "退回修改通知" });
  await expect(failedItem).toContainText("发送失败");
  await expect(failedItem.getByRole("button", { name: "重新发送" })).toHaveCount(1);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(digestItem).toBeVisible();
  await expect(failedItem).toBeVisible();
  expect(unexpectedApi).toEqual([]);
});

test("fund account transfer SMS retry stays with the current eligible transfer", async ({ page }) => {
  const unexpectedApi: string[] = [];
  const statusReads: string[] = [];
  const retryBodies: unknown[] = [];
  const match = (path: string) => (url: URL) => url.pathname === path;
  await page.route(url => url.pathname.startsWith("/api/"), async route => {
    unexpectedApi.push(new URL(route.request().url()).pathname);
    await route.fulfill({ json: {} });
  });
  await routeCoreDetailMocks(page);
  await page.route(match("/api/fund-accounts"), route => route.fulfill({ json: { accounts: [], projects: [], notice: "" } }));
  await page.route(match("/api/fund-accounts/tab-badges"), route => route.fulfill({
    json: {
      offlineBackfills: { pending: 0, returned: 0 },
      cashReturns: { pending: 0, returned: 0 },
      advances: { pending: 0, returned: 0 },
      nonOpIncomes: { pending: 0, returned: 0 },
      companyPoolReceipts: { pending: 0, returned: 0 },
      legacyDebtOffsets: { pending: 0 },
      principalBackfills: { pending: 0, returned: 0 },
      bankFees: { pending: 0, returned: 0 }
    }
  }));
  await page.route(match("/api/offline-paid-backfills"), route => route.fulfill({ json: { items: [], canCreate: false } }));
  await page.route(match("/api/project-cash-returns"), route => route.fulfill({ json: { items: [] } }));
  await page.route(match("/api/fund-account-advance-receipts"), route => route.fulfill({ json: { items: [] } }));
  await page.route(match("/api/non-operating-incomes"), route => route.fulfill({ json: { items: [] } }));
  await page.route(match("/api/principal-repayment-backfills"), route => route.fulfill({ json: { items: [], readOnly: true } }));
  await page.route(match("/api/bank-fees"), route => route.fulfill({ json: { items: [], summary: {} } }));
  await page.route(match("/api/user-form-drafts"), route =>
    route.fulfill({
      json: { items: [], availableActions: ["create_draft", "update_draft", "delete_draft"] }
    })
  );
  const row = {
    id: "eligible-transfer", revision: 2, status: "pending_receipt", canReceive: true, canResolveRejection: false,
    sourceScopeKey: "public_cash", destinationScopeKey: "company:1", amountYuan: "5.0000",
    transferredOn: "2026-11-18", evidenceReference: "真实到账待确认", actions: []
  };
  let eligible = true;
  await page.route(match("/api/fund-account-transfers"), route => route.fulfill({ json: {
    canRegisterCash: false, canRegisterCompany: false,
    transfers: [{ ...row, canReceive: eligible }, { ...row, id: "unavailable-transfer", canReceive: false }]
  } }));
  const statusPath = "/api/fund-account-transfers/eligible-transfer/duty-sms";
  let status = { attemptId: "transfer-original", status: "failed", canRetry: true };
  await page.route(match(statusPath), route => {
    statusReads.push(route.request().url());
    return route.fulfill({ json: { notice: status } });
  });
  await page.route(match(statusPath + "/retry"), route => {
    retryBodies.push(route.request().postDataJSON());
    status = { attemptId: "transfer-retry", status: "queued", canRetry: false };
    return route.fulfill({ status: 201, json: status });
  });

  await mockRead(page, "/api/projects", []);
  await loginWithMockedAuth(page, ["finance_staff"], ["finance_staff"]);
  await expect(page.getByRole("heading", { name: "首页" })).toBeVisible();
  await page.goto("/资金账户");
  await page.getByText("内部调拨与保管", { exact: true }).click();
  await page.getByRole("tab", { name: "资金转款", exact: true }).click();
  const panel = page.getByRole("region", { name: "待办短信" });
  await expect(panel).toHaveCount(1);
  await panel.getByRole("button", { name: "重新发送" }).click();
  await expect(panel).toContainText("等待发送");
  expect(retryBodies).toEqual([{ attemptId: "transfer-original" }]);
  expect(statusReads).toHaveLength(1);

  eligible = false;
  await page.reload();
  await page.getByText("内部调拨与保管", { exact: true }).click();
  await page.getByRole("tab", { name: "资金转款", exact: true }).click();
  await expect(page.getByText("转出依据：真实到账待确认").first()).toBeVisible();
  await expect(panel).toHaveCount(0);
  expect(statusReads).toHaveLength(1);
  expect(unexpectedApi).toEqual([]);
});

test("company transfer SMS retries only the chosen independent reconciliation duty", async ({ page }) => {
  const unexpectedApi: string[] = [];
  const retryBodies: unknown[] = [];
  let statusReads = 0;
  const match = (path: string) => (url: URL) => url.pathname === path;
  await page.route(url => url.pathname.startsWith("/api/"), async route => {
    unexpectedApi.push(new URL(route.request().url()).pathname);
    await route.fulfill({ json: {} });
  });
  await routeCoreDetailMocks(page);
  const row = {
    id: "company-transfer", code: "HZ-E2E", kindLabel: "资金转存", status: "approved", statusLabel: "已终审",
    sourceCompany: "合成甲公司", destinationCompany: "合成乙公司", sourceScope: "公司自有资金", destinationScope: "公司自有资金",
    amountCents: "500", sentCents: "400", receivedCents: "0", returnedCents: "0", inTransitCents: "400",
    reason: "合成转款", approvalActions: [], events: [], canApprove: false, canExecute: true
  };
  let authorized = true;
  await page.route(match("/api/company-transfers"), route => route.fulfill({ json: {
    rows: [{ ...row, canExecute: authorized }], total: 1, projects: [], companies: [],
    legacyOptions: [], originalLoans: [], originalProxies: [], balances: [], notice: ""
  } }));
  await page.route(match("/api/approval-forms/company_transfer/company-transfer/capability"), route => route.fulfill({ status: 404, json: {} }));
  await mockApprovalProgress(page, [{ businessType: "company_transfer", businessId: "company-transfer" }]);
  const statusPath = "/api/company-transfers/company-transfer/duty-sms";
  const statuses = [
    { attemptId: "outgoing-unknown", dutyName: "登记实际出款", status: "unknown", canRetry: false },
    { attemptId: "incoming-original", dutyName: "独立确认第一笔到账", status: "failed", canRetry: true },
    { attemptId: "other-original", dutyName: "独立确认第二笔到账", status: "failed", canRetry: true }
  ];
  await page.route(match(statusPath), route => {
    statusReads++;
    return route.fulfill({ json: { notices: statuses } });
  });
  await page.route(match(statusPath + "/retry"), route => {
    retryBodies.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: {
      ...statuses[1], attemptId: "incoming-retry", status: "queued", canRetry: false
    } });
  });
  await mockRead(page, "/api/projects", []);
  await loginWithMockedAuth(page, ["finance_staff"], ["finance_staff"]);
  await expect(page.getByRole("heading", { name: "首页" })).toBeVisible();
  await page.goto("/公司互转台账");
  const panel = page.getByRole("region", { name: "公司互转待办短信" });
  await expect(panel.getByRole("button", { name: "重新发送" })).toHaveCount(2);
  await panel.getByRole("listitem").filter({ hasText: "第一笔" }).getByRole("button", { name: "重新发送" }).click();
  await expect(panel.getByRole("listitem").filter({ hasText: "第一笔" })).toContainText("等待发送");
  await expect(panel.getByRole("listitem").filter({ hasText: "第二笔" })).toContainText("发送失败");
  await expect(panel.getByRole("listitem").filter({ hasText: "登记实际出款" })).toContainText("发送结果待确认");
  expect(retryBodies).toEqual([{ attemptId: "incoming-original" }]);
  authorized = false;
  await page.reload();
  await expect(page.getByRole("heading", { name: /HZ-E2E/ })).toBeVisible();
  await expect(panel).toHaveCount(0);
  expect(statusReads).toBe(1);
  expect(unexpectedApi).toEqual([]);
});

test("general procurement keeps SMS retry on the current independent duty", async ({ page }) => {
  const unexpectedApi: string[] = [];
  const attempts: unknown[] = [];
  let statusReads = 0;
  const match = (path: string) => (url: URL) => url.pathname === path;
  await page.route(url => url.pathname.startsWith("/api/"), async route => {
    unexpectedApi.push(new URL(route.request().url()).pathname);
    await route.fulfill({ json: {} });
  });
  await routeCoreDetailMocks(page);
  const path = "/api/general-procurements/synthetic-general";
  let state = { revision: 1, status: "approval_pending", canReview: true, canProcure: false, canEdit: false, requestProtocolVersion: 2 };
  await page.route(match(path), route => route.fulfill({ json: {
    id: "synthetic-general", code: "CG-E2E", statusLabel: "综合采购待办理", projectName: "合成项目",
    applicantName: "合成申请人", categoryLabel: "合成材料", reason: "合成用途",
    estimatedAmount: null, approvals: [], submissions: [], payments: [], ...state
  } }));
  await page.route(match("/api/approval-forms/general_procurement/synthetic-general/capability"), route => route.fulfill({ status: 404, json: {} }));
  await page.route(match("/api/approval-progress"), route => route.fulfill({ json: { items: [], nextCursor: null } }));
  const approval = [
    { attemptId: "procurement-original", dutyName: "部门并联审批", status: "failed", canRetry: true },
    { attemptId: "director-unknown", dutyName: "主管并联审批", status: "unknown", canRetry: false }
  ];
  const correction = { attemptId: "correction-original", dutyName: "退回修改", status: "failed", canRetry: true };
  await page.route(match(path + "/duty-sms"), route => {
    statusReads++;
    const notices = state.status === "approval_pending" ? approval : state.status === "returned" ? [correction] : [
      { attemptId: "buyer-accepted", dutyName: "综合部采购", status: "accepted", canRetry: false }
    ];
    return route.fulfill({ json: { notices } });
  });
  await page.route(match(path + "/duty-sms/retry"), route => {
    const body = route.request().postDataJSON();
    attempts.push(body);
    const selected = body.attemptId === approval[0].attemptId ? approval[0] : correction;
    return route.fulfill({ status: 201, json: { ...selected, attemptId: selected.attemptId + "-retry", status: "accepted", canRetry: false } });
  });
  await mockRead(page, "/api/projects", []);
  await loginWithMockedAuth(page, ["comprehensive_director"], ["comprehensive_director"]);
  await expect(page.getByRole("heading", { name: "首页" })).toBeVisible();
  await page.goto("/综合采购申请/synthetic-general");
  const panel = page.getByRole("region", { name: "综合采购待办短信" });
  await expect(panel.getByRole("button", { name: "重新发送" })).toHaveCount(1);
  await panel.getByRole("listitem").filter({ hasText: "部门并联审批" }).getByRole("button", { name: "重新发送" }).click();
  await expect(panel.getByRole("listitem").filter({ hasText: "部门并联审批" })).toContainText("短信已发出");
  await expect(panel.getByRole("listitem").filter({ hasText: "主管并联审批" })).toContainText("发送结果待确认");

  state = { ...state, revision: 2, status: "approved_pending_procurement", canReview: false, canProcure: true };
  await page.reload();
  await expect(panel).toContainText("综合部采购");
  await expect(panel.getByRole("button", { name: "重新发送" })).toHaveCount(0);

  state = { ...state, revision: 3, status: "returned", canProcure: false, canEdit: true };
  await page.reload();
  await panel.getByRole("listitem").filter({ hasText: "退回修改" }).getByRole("button", { name: "重新发送" }).click();
  await expect(panel).toContainText("短信已发出");
  expect(attempts).toEqual([{ attemptId: "procurement-original" }, { attemptId: "correction-original" }]);

  state = { ...state, revision: 4, requestProtocolVersion: 1 };
  await page.reload();
  await expect(page.getByRole("heading", { name: "综合采购申请" })).toBeVisible();
  await expect(panel).toHaveCount(0);
  expect(statusReads).toBe(3);
  expect(unexpectedApi).toEqual([]);
});

test("independent reviews retry only their own current SMS attempt and balance round", async ({ page }) => {
  const unexpectedApi: string[] = [];
  const retries: Array<{ path: string; body: unknown }> = [];
  const statusReads: string[] = [];
  const match = (path: string) => (url: URL) => url.pathname === path;
  const respond = async (path: string, value: unknown) => page.route(match(path), route => route.fulfill({ json: value }));
  await page.route(url => url.pathname.startsWith("/api/"), async route => {
    unexpectedApi.push(new URL(route.request().url()).pathname);
    await route.fulfill({ json: {} });
  });
  await routeCoreDetailMocks(page);
  await mockApprovalProgress(page, [
    { businessType: "contract_version", businessId: "contract-version-e2e" },
    { businessType: "settlement", businessId: "settlement-e2e" },
    { businessType: "payment_request", businessId: "FK-E2E-001" },
    { businessType: "fund_account_balance_registration", businessId: "fund-review", pending: true }
  ]);
  const project = { id: "review-project", name: "合成项目", code: "XM-E2E" };
  await respond("/api/projects", [project]);
  await respond("/api/funds-workbench", { items: [], viewCounts: {} });
  await respond("/api/contract-economic-reviews", { canReview: true, documents: [], candidates: [], pendingSettlements: [], reviews: [
    { id: "economic-review", canFinanceReview: true, status: "pending_finance_review", revision: 2, coverage: [], reason: "履约财务样例" },
    { id: "economic-contract-stage", canContractReview: true, canFinanceReview: false, revision: 1, coverage: [], reason: "合同专业样例" }
  ] });
  await page.route(url => /^\/api\/approval-forms\/(contract_economic_review|fund_account_balance_registration)\/[a-z-]+\/capability$/u.test(url.pathname),
    route => route.fulfill({ status: 404, json: {} }));

  const registration = {
    id: "fund-review", approvalInstanceId: "fund-review-round", kind: "correction", status: "pending_review",
    version: 2, balanceYuan: "5.0000", asOfDate: "2026-11-18", canConfirm: true, sources: []
  };
  const balancePath = "/api/fund-accounts/registrations/fund-review/review";
  await respond(balancePath, {
    ...registration, projects: [], account: {
      scopeKey: "public_cash", name: "合成公共现金", kind: "public_cash", history: [registration],
      sources: [], projectBalances: [], registeredPayments: []
    }
  });
  const cases = [
    ["/api/contract-economic-reviews/economic-review", "履约原键"],
    [balancePath, "余额原键"]
  ];
  for (const [path, attemptId] of cases) {
    await page.route(match(path + "/duty-sms"), route => {
      statusReads.push(path);
      return route.fulfill({ json: { notice: { attemptId, status: "failed", canRetry: true } } });
    });
    await page.route(match(path + "/duty-sms/retry"), route => {
      retries.push({ path, body: route.request().postDataJSON() });
      return route.fulfill({ status: 201, json: { attemptId: attemptId + "-retry", status: "queued", canRetry: false } });
    });
  }

  await loginWithMockedAuth(page, ["finance_director", "contract_director"], ["finance_director", "contract_director"]);
  await expect(page.getByRole("heading", { name: "首页" })).toBeVisible();
  await page.goto("/合同工作台/专项核对?projectId=review-project");
  const panel = page.getByRole("region", { name: "待办短信" });
  await expect(panel).toHaveCount(1);
  await panel.first().getByRole("button", { name: "重新发送" }).click();
  await expect(panel.first()).toContainText("等待发送");

  await page.goto("/资金余额复核/fund-review");
  await page.getByRole("button", { name: "复核余额更正" }).click();
  await expect(page.getByText("处理余额核对更正", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "重新发送" }).click();
  await expect(panel).toContainText("等待发送");
  expect(retries).toEqual(cases.map(([path, attemptId]) => ({
    path, body: path === balancePath ? { attemptId, expectedApprovalInstanceId: "fund-review-round" } : { attemptId }
  })));
  expect(new Set(statusReads)).toEqual(new Set(cases.map(([path]) => path)));
  expect(unexpectedApi).toEqual([]);
});

test("payment approval SMS retry follows the current review and stays separate from registration", async ({ page }) => {
  const unexpectedApi: string[] = [];
  const attempts: unknown[] = [];
  let statusReads = 0;
  let allowed = true;
  const match = (path: string) => (url: URL) => url.pathname === path;
  await page.route(url => url.pathname.startsWith("/api/"), async route => {
    unexpectedApi.push(new URL(route.request().url()).pathname);
    await route.fulfill({ json: {} });
  });
  await routeCoreDetailMocks(page, false, () => allowed);
  for (const suffix of ["work-items", "recorded-items"]) {
    await page.route(match("/api/payment-executions/" + suffix), route => route.fulfill({ json: { items: [] } }));
  }
  const path = "/api/payments/FK-E2E-001/approval/duty-sms";
  await page.route(match(path), route => {
    statusReads++;
    return route.fulfill({ json: { notice: { attemptId: "current-approval-original", status: "failed", canRetry: true } } });
  });
  await page.route(match(path + "/retry"), route => {
    attempts.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: { attemptId: "current-approval-retry", status: "queued", canRetry: false } });
  });
  await loginWithMockedAuth(page, ["finance_director"], ["finance_director"]);
  await expect(page.getByRole("heading", { name: "首页" })).toBeVisible();
  await page.goto("/付款管理/FK-E2E-001");
  const panel = page.getByRole("region", { name: "待办短信" });
  await panel.getByRole("button", { name: "重新发送" }).click();
  await expect(panel).toContainText("等待发送");
  expect(attempts).toEqual([{ attemptId: "current-approval-original" }]);
  allowed = false;
  await page.reload();
  await expect(page.getByRole("heading", { name: /FK-E2E-001/ })).toBeVisible();
  await expect(panel).toHaveCount(0);
  expect(statusReads).toBe(1);
  expect(unexpectedApi).toEqual([]);
});

test("company transfer deep link opens one authorized record on reload without searching pages", async ({ page }) => {
  const listQueries: string[] = [];
  const detailReads: string[] = [];
  const unexpectedApi: string[] = [];
  const row = {
    id: "exact-transfer", code: "HZ-EXACT", kindLabel: "资金转存", statusLabel: "已完成", status: "approved",
    sourceCompany: "合成转出公司", destinationCompany: "合成转入公司", sourceScope: "项目资金", destinationScope: "项目资金",
    amountCents: "100", sentCents: "100", receivedCents: "100", returnedCents: "0", inTransitCents: "0",
    approvalActions: [], events: [], canApprove: false, canExecute: false
  };
  await page.route(url => url.pathname.startsWith("/api/"), async route => {
    unexpectedApi.push(new URL(route.request().url()).pathname);
    await route.fulfill({ json: {} });
  });
  await routeCoreDetailMocks(page);
  await page.route(url => url.pathname === "/api/company-transfers", route => {
    listQueries.push(new URL(route.request().url()).search);
    return route.fulfill({ json: {
      total: 100, rows: [], projects: [{ id: "sample-project", name: "合成项目" }], companies: [],
      legacyOptions: [], originalLoans: [], originalProxies: [], balances: []
    } });
  });
  await page.route(url => /^\/api\/company-transfers\/(exact-transfer|hidden-transfer)$/u.test(url.pathname), route => {
    const id = new URL(route.request().url()).pathname.split("/").at(-1)!;
    detailReads.push(id);
    return id === row.id ? route.fulfill({ json: row }) :
      route.fulfill({ status: 404, json: { message: "互转记录不存在或当前账号无权查看" } });
  });
  await page.route(url => url.pathname === "/api/approval-forms/company_transfer/exact-transfer/capability",
    route => route.fulfill({ status: 404, json: {} }));
  await mockApprovalProgress(page, [{ businessType: "company_transfer", businessId: "exact-transfer" }]);
  await mockRead(page, "/api/projects", []);
  await loginWithMockedAuth(page, ["finance_staff"], ["finance_staff"]);
  await expect(page.getByRole("heading", { name: "首页" })).toBeVisible();
  const target = "/公司互转台账?projectId=sample-project&transferId=exact-transfer";
  await page.goto(target);
  await expect(page.getByRole("heading", { name: /HZ-EXACT/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: /HZ-EXACT/ })).toBeVisible();
  expect(detailReads).toEqual(["exact-transfer", "exact-transfer"]);
  expect(listQueries).toEqual([]);

  await page.goto(target.replace("exact-transfer", "hidden-transfer"));
  await expect(page.getByText("互转记录不存在或当前账号无权查看", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: /HZ-EXACT/ })).toHaveCount(0);
  expect(detailReads.at(-1)).toBe("hidden-transfer");
  expect(listQueries).toEqual([]);
  await page.getByRole("link", { name: "返回公司互转台账" }).click();
  await expect.poll(() => listQueries).toEqual(["?projectId=sample-project&page=1"]);
  expect(unexpectedApi).toEqual([]);
});

async function assertEnterpriseUiGeometry(page: Page, contextLabel: string) {
  const report = await page.evaluate(() => {
    const docScrollWidth = document.documentElement.scrollWidth;
    const docClientWidth = document.documentElement.clientWidth;

    const keywordWidths: Array<{ selector: string; width: number }> = [];
    for (const el of document.querySelectorAll<HTMLElement>(".jg-filter-bar__keyword, .filter-field--keyword")) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        keywordWidths.push({
          selector: el.className,
          width: Math.round(rect.width * 100) / 100
        });
      }
    }

    const headerActionRows: Array<{ heights: number[]; spread: number }> = [];
    for (const container of document.querySelectorAll<HTMLElement>(
      ".jg-page-header__actions, .business-page-header__actions"
    )) {
      const visibleControls = Array.from(container.querySelectorAll<HTMLElement>("a, button")).filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
      const rowGroups: Array<{ top: number; heights: number[] }> = [];
      for (const el of visibleControls) {
        const rect = el.getBoundingClientRect();
        const group = rowGroups.find((g) => Math.abs(g.top - rect.top) <= 6);
        if (group) {
          group.heights.push(rect.height);
        } else {
          rowGroups.push({ top: rect.top, heights: [rect.height] });
        }
      }
      for (const group of rowGroups) {
        if (group.heights.length >= 2) {
          const spread = Math.max(...group.heights) - Math.min(...group.heights);
          headerActionRows.push({
            heights: group.heights.map((h) => Math.round(h * 100) / 100),
            spread: Math.round(spread * 100) / 100
          });
        }
      }
    }

    const monoCodes: Array<{
      text: string;
      textOverflow: string;
      whiteSpace: string;
      overflowX: string;
      truncated: boolean;
      hasTitle: boolean;
    }> = [];
    for (const el of document.querySelectorAll<HTMLElement>(".jg-mono-code")) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const style = window.getComputedStyle(el);
      const truncated = el.scrollWidth > el.clientWidth + 1;
      const title =
        el.getAttribute("title")?.trim() ||
        el.closest<HTMLElement>("[title]")?.getAttribute("title")?.trim() ||
        "";
      monoCodes.push({
        text: (el.textContent ?? "").trim(),
        textOverflow: style.textOverflow,
        whiteSpace: style.whiteSpace,
        overflowX: style.overflowX,
        truncated,
        hasTitle: title.length > 0
      });
    }

    return {
      docScrollWidth,
      docClientWidth,
      keywordWidths,
      headerActionRows,
      monoCodes
    };
  });

  expect(
    report.docScrollWidth,
    `${contextLabel}: 整页不得发生水平溢出（scrollWidth=${report.docScrollWidth}, clientWidth=${report.docClientWidth}）`
  ).toBeLessThanOrEqual(report.docClientWidth);

  expect(
    report.keywordWidths.length,
    `${contextLabel}: 预期至少检测到 1 个可见搜索框`
  ).toBeGreaterThan(0);
  for (const item of report.keywordWidths) {
    expect(
      item.width,
      `${contextLabel}: 桌面搜索框宽度 (${item.width}px) 不得超过 360px`
    ).toBeLessThanOrEqual(360);
  }

  expect(
    report.headerActionRows.length,
    `${contextLabel}: 预期至少检测到 1 组同排多按钮页头操作区`
  ).toBeGreaterThan(0);
  for (const row of report.headerActionRows) {
    expect(
      row.spread,
      `${contextLabel}: 同排页头按钮高差 (${row.spread}px, heights=${JSON.stringify(row.heights)}) 不得超过 2px`
    ).toBeLessThanOrEqual(2);
  }

  expect(
    report.monoCodes.length,
    `${contextLabel}: 预期至少检测到 1 个可见 .jg-mono-code 单号元素`
  ).toBeGreaterThan(0);
  for (const code of report.monoCodes) {
    expect(
      code.textOverflow,
      `${contextLabel}: .jg-mono-code (${code.text}) 必须设置 text-overflow: ellipsis`
    ).toBe("ellipsis");
    expect(
      code.whiteSpace,
      `${contextLabel}: .jg-mono-code (${code.text}) 必须设置 white-space: nowrap 防腰斩换行`
    ).toBe("nowrap");
    expect(
      code.overflowX,
      `${contextLabel}: .jg-mono-code (${code.text}) 必须设置 overflow: hidden`
    ).toBe("hidden");
    if (code.truncated) {
      expect(
        code.hasTitle,
        `${contextLabel}: 发生截断的 .jg-mono-code (${code.text}) 必须具备非空 title 提示`
      ).toBe(true);
    }
  }
}

test("enterprise UI geometry sentinels enforce filter width, header alignment, zero horizontal overflow, and mono-code ellipsis", async ({ page }) => {
  await page.route((url) => url.pathname.startsWith("/api/"), (route) => route.fulfill({ json: {} }));
  await routeCoreDetailMocks(page);
  await mockRead(page, "/api/projects", [
    { id: "proj-geo-1", code: "GC-2026-001", name: "西山区草海片区市政配套工程" }
  ]);
  await mockRead(page, "/api/external-contract-applications", []);
  await mockRead(page, "/api/projects/owner-contracts/ledger", {
    contracts: [],
    summary: { effectiveFixedTotalCents: "0" }
  });
  await mockRead(page, "/api/contract-relationship-ledger", {
    rows: [],
    totals: [],
    companies: [],
    asOf: "2026-12-11",
    readAt: "2026-12-11T08:00:00Z"
  });
  await page.route((url) => url.pathname === "/api/settlements/workbench-unified", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            rowKey: "signed_contract_settlement:settle-geo-1",
            recordKind: "signed_contract_settlement",
            entityId: "settle-geo-1",
            settlementId: "settle-geo-1",
            sourceMode: "signed_settlement",
            sourceModeLabel: "已签结算登记",
            relationship: "inside",
            relationshipLabel: "表内下游",
            direction: "positive",
            code: "JS-OPEN-FC2FEBBC-2026-0001",
            title: "西山区草海市政钢材供应框架合同 11月已签结算",
            period: "2026-11",
            projectId: "proj-geo-1",
            projectName: "西山区草海片区市政配套工程",
            projectContractingMode: "external_construction_enterprise",
            contractKind: "downstream",
            contractId: "contract-geo-1",
            contractNo: "HT-OPEN-FC2FEBBC-2026-0001",
            contractName: "西山区草海市政钢材供应框架合同",
            signingParty: "昆明建工总包有限公司",
            counterparty: "云南建工钢材供应链有限公司",
            settlementCategory: "progress",
            settlementCategoryLabel: "进度结算",
            amountCents: "128050000",
            amountYuan: "1280500.0000",
            amountDisplay: "¥1,280,500.00",
            payableAmountYuan: "1280500.0000",
            retentionWithheldYuan: "0.0000",
            deductionAmountYuan: "0.0000",
            status: "pending_review",
            statusLabel: "待合同主管复核",
            bucket: "in_progress",
            stage: "pending_review",
            stageLabel: "待合同主管复核",
            currentHandlerLabel: "合同主管",
            isMyTurn: true,
            returnReason: null,
            ownerUserId: "u-staff",
            ownerName: "合同经办",
            createdAt: "2026-12-11T08:00:00.000Z",
            updatedAt: "2026-12-11T08:00:00.000Z",
            targetPath: "/结算工作台/已签登记?projectId=proj-geo-1&settlementId=settle-geo-1",
            primaryActionLabel: "去复核",
            canDeleteDraft: false,
            draftRevision: 1
          }
        ],
        meta: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
        viewCounts: { in_progress: 1, my_drafts: 0, returned_for_revision: 0, ended: 0 },
        stageCounts: {
          pending_review: 1,
          pending_confirm: 0,
          legacy_in_progress: 0,
          returned_for_revision: 0
        },
        effectiveCrossCount: {
          canReadLedger: true,
          effectiveTotal: 1,
          effectiveByCategory: { inside: 1, outside: 0, upward: 0, owner: 0 },
          unclassifiedCount: 0
        }
      }
    })
  );
  await page.route((url) => url.pathname === "/api/settlements/ledger-cross-counts", (route) =>
    route.fulfill({
      json: {
        effectiveTotal: 1,
        effectiveByCategory: { inside: 1, outside: 0, upward: 0, owner: 0 },
        unclassifiedCount: 0,
        inProgressTotal: 1,
        inProgressByStage: { pending_review: 1, pending_confirm: 0, legacy_in_progress: 0 }
      }
    })
  );
  await page.route((url) => url.pathname === "/api/settlements/workbench", (route) =>
    route.fulfill({
      json: {
        rows: [
          {
            id: "settle-geo-1",
            projectId: "proj-geo-1",
            settlementNo: "JS-OPEN-FC2FEBBC-2026-0001",
            contractNo: "HT-OPEN-FC2FEBBC-2026-0001",
            contractName: "西山区草海市政钢材供应框架合同",
            counterparty: "云南建工钢材供应链有限公司",
            project: "西山区草海片区市政配套工程",
            period: "2026-11",
            amount: "¥1,280,500.00",
            paymentTermsVersion: "v1",
            currentNode: "待归档确认",
            nodeTone: "primary",
            ownerDepartment: "合同部",
            pendingOwner: "合同主管",
            stalledFor: "1 天",
            returnReason: "—",
            nextAction: "查看详情",
            updatedAt: "2026-12-11",
            lifecycleKind: "formal",
            revision: 1,
            lifecycleUpdatedAt: "2026-12-11T08:00:00.000Z"
          }
        ],
        view: "formal_ledger",
        summary: { formal_ledger: 1, my_drafts: 0, returned_for_revision: 0, ended: 0 },
        meta: { page: 1, pageSize: 20, total: 1, totalPages: 1 }
      }
    })
  );
  await page.route((url) => url.pathname === "/api/contracts/workbench-unified", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            rowKey: "contract_version:cv-geo-1",
            recordKind: "contract_version",
            contractId: "contract-geo-1",
            entityId: "cv-geo-1",
            relationship: "inside",
            relationshipLabel: "表内合同",
            sourceMode: "new_approval",
            sourceModeLabel: "新签送审",
            code: "HT-OPEN-FC2FEBBC-2026-0001",
            name: "西山区草海市政钢材供应框架合同",
            versionNo: 1,
            isSupplementOrChange: false,
            projectId: "proj-geo-1",
            projectName: "西山区草海片区市政配套工程",
            projectContractingMode: "affiliated",
            partyAName: "昆明建工总包有限公司",
            partyBName: "云南建工钢材供应链有限公司",
            amountYuan: "3680000.0000",
            amountDisplay: "¥3,680,000.00",
            status: "in_approval",
            statusLabel: "审批中",
            bucket: "in_progress",
            stage: "in_approval",
            stageLabel: "审批中",
            currentHandlerLabel: "合同主管（审批中）",
            isMyTurn: true,
            returnReason: null,
            ownerUserId: "u-staff",
            ownerName: "合同经办",
            createdAt: "2026-12-11T08:00:00.000Z",
            updatedAt: "2026-12-11T08:00:00.000Z",
            targetPath: "/合同管理/contract-geo-1?versionId=cv-geo-1",
            primaryActionLabel: "去审批",
            canDeleteDraft: false,
            draftRevision: 1,
            endedAt: null,
            retentionProtected: false,
            canToggleRetention: false,
            canInitiatePayment: false
          }
        ],
        meta: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
        viewCounts: { in_progress: 1, my_drafts: 0, returned_for_revision: 0, ended: 0 },
        stageCounts: {
          in_approval: 1,
          pending_seal: 0,
          pending_archive_upload: 0,
          pending_archive_confirm_or_confirm: 0,
          returned_for_revision: 0
        },
        effectiveCrossCount: {
          effectiveTotal: 1,
          effectiveByCategory: { inside: 1, outside: 0, upward: 0, owner: 0 },
          unclassifiedCount: 0
        }
      }
    })
  );

  await loginWithMockedAuth(page, ["contract_director", "contract_staff"], ["contract_director", "contract_staff"]);
  await expect(page.getByRole("heading", { name: "首页" })).toBeVisible();

  const viewports = [
    { width: 1280, height: 800, label: "1280x800" },
    { width: 1440, height: 900, label: "1440x900" }
  ];

  for (const vp of viewports) {
    await page.setViewportSize({ width: vp.width, height: vp.height });

    await page.goto("/结算工作台?view=formal_ledger");
    await expect(page.getByRole("heading", { name: "结算工作台" })).toBeVisible();
    await expect(page.locator(".jg-mono-code").first()).toBeVisible();
    await assertEnterpriseUiGeometry(page, `/结算工作台 @ ${vp.label}`);

    await page.goto("/合同工作台?view=in_progress");
    await expect(page.getByRole("heading", { name: "合同工作台" })).toBeVisible();
    await expect(page.locator(".jg-mono-code").first()).toBeVisible();
    await assertEnterpriseUiGeometry(page, `/合同工作台 @ ${vp.label}`);
  }
});

async function assertTypographyGeometrySentinels(
  page: Page,
  contextLabel: string,
  options: {
    expectMobileCards?: boolean;
    expectSingleLineTruncated?: boolean;
    checkMobileAmountNoWrap?: boolean;
  } = {}
) {
  const {
    expectMobileCards = false,
    expectSingleLineTruncated = false,
    checkMobileAmountNoWrap = true
  } = options;

  const report = await page.evaluate(() => {
    const docScrollWidth = document.documentElement.scrollWidth;
    const innerWidth = window.innerWidth;

    const isVisibleElement = (el: HTMLElement) => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = window.getComputedStyle(el);
      return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
    };

    const countVisualTextLines = (el: HTMLElement): number => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0.5 && r.height > 0.5);
      if (rects.length === 0) return 0;
      const bands: Array<{ top: number; bottom: number }> = [];
      for (const rect of rects) {
        const existing = bands.find(
          (band) => Math.min(band.bottom, rect.bottom) - Math.max(band.top, rect.top) > 1
        );
        if (existing) {
          existing.top = Math.min(existing.top, rect.top);
          existing.bottom = Math.max(existing.bottom, rect.bottom);
        } else {
          bands.push({ top: rect.top, bottom: rect.bottom });
        }
      }
      return bands.length;
    };

    const amountItems: Array<{
      text: string;
      lineCount: number;
      right: number;
      whiteSpace: string;
    }> = [];
    for (const el of document.querySelectorAll<HTMLElement>(".jg-amount, .jg-money")) {
      if (el.querySelector(".jg-amount, .jg-money")) continue;
      if (!isVisibleElement(el)) continue;
      const text = (el.textContent ?? "").trim();
      if (!text) continue;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      amountItems.push({
        text,
        lineCount: countVisualTextLines(el),
        right: Math.round(rect.right * 100) / 100,
        whiteSpace: style.whiteSpace
      });
    }

    const mobileCardCount = Array.from(
      document.querySelectorAll<HTMLElement>(".jg-mobile-record-card")
    ).filter(isVisibleElement).length;

    const mobileCardValues: Array<{ selector: string; text: string; fontSize: number }> = [];
    for (const el of document.querySelectorAll<HTMLElement>(
      ".jg-mobile-record-card__title, .jg-mobile-record-card__amount-value, .jg-mobile-record-card__fact dd"
    )) {
      if (!isVisibleElement(el)) continue;
      const text = (el.textContent ?? "").trim();
      if (!text) continue;
      mobileCardValues.push({
        selector: el.className || el.tagName.toLowerCase(),
        text,
        fontSize: Math.round(parseFloat(window.getComputedStyle(el).fontSize) * 100) / 100
      });
    }

    const mobileCardLabels: Array<{ selector: string; text: string; fontSize: number }> = [];
    for (const el of document.querySelectorAll<HTMLElement>(
      ".jg-mobile-record-card__amount-label, .jg-mobile-record-card__fact dt, .jg-mobile-record-card__code"
    )) {
      if (!isVisibleElement(el)) continue;
      const text = (el.textContent ?? "").trim();
      if (!text) continue;
      mobileCardLabels.push({
        selector: el.className || el.tagName.toLowerCase(),
        text,
        fontSize: Math.round(parseFloat(window.getComputedStyle(el).fontSize) * 100) / 100
      });
    }

    const hasDirectText = (el: HTMLElement) =>
      Array.from(el.childNodes).some(
        (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim().length > 0
      );

    const singleLineTruncated: Array<{
      className: string;
      text: string;
      fontSize: number;
      lineHeight: number;
      ratio: number;
    }> = [];
    for (const el of document.body.querySelectorAll<HTMLElement>("*")) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 4 || rect.height <= 4) continue;
      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") continue;
      const hidesOverflow =
        style.overflowX === "hidden" || style.overflowY === "hidden" || style.overflow === "hidden";
      if (!hidesOverflow || style.whiteSpace !== "nowrap") continue;
      if (style.textOverflow !== "ellipsis" && el.scrollWidth <= el.clientWidth + 1) continue;
      if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SVG") continue;
      const text = (el.textContent ?? "").trim();
      if (!text) continue;
      if (!hasDirectText(el) && el.querySelector("*")) continue;
      const fontSize = parseFloat(style.fontSize);
      const parsedLineHeight = parseFloat(style.lineHeight);
      if (!Number.isFinite(fontSize) || fontSize <= 0) continue;
      const lineHeight = Number.isFinite(parsedLineHeight) ? parsedLineHeight : fontSize * 1.25;
      singleLineTruncated.push({
        className: typeof el.className === "string" ? el.className : el.tagName.toLowerCase(),
        text: text.slice(0, 40),
        fontSize: Math.round(fontSize * 100) / 100,
        lineHeight: Math.round(lineHeight * 100) / 100,
        ratio: Math.round((lineHeight / fontSize) * 1000) / 1000
      });
    }

    return {
      docScrollWidth,
      innerWidth,
      amountItems,
      mobileCardCount,
      mobileCardValues,
      mobileCardLabels,
      singleLineTruncated
    };
  });

  // 哨兵 5：移动端零横向溢出与金额单行不断裂
  expect(
    report.docScrollWidth,
    `${contextLabel}: 整页不得发生横向溢出（scrollWidth=${report.docScrollWidth}, innerWidth=${report.innerWidth}）`
  ).toBeLessThanOrEqual(report.innerWidth + 1);

  if (checkMobileAmountNoWrap) {
    expect(
      report.amountItems.length,
      `${contextLabel}: 预期至少检测到 1 个可见 .jg-amount / .jg-money 金额元素`
    ).toBeGreaterThan(0);
    for (const item of report.amountItems) {
      expect(
        item.lineCount,
        `${contextLabel}: 金额 "${item.text}" 必须单行完整呈现（检测到 ${item.lineCount} 行, white-space=${item.whiteSpace}）`
      ).toBe(1);
      expect(
        item.right,
        `${contextLabel}: 金额 "${item.text}" 右边缘 (${item.right}px) 不得超出视口宽度 (${report.innerWidth}px)`
      ).toBeLessThanOrEqual(report.innerWidth + 1);
    }
  }

  // 哨兵 6：移动端记录卡最小可读字号与单行截断防降部裁切
  if (expectMobileCards) {
    expect(
      report.mobileCardCount,
      `${contextLabel}: 预期至少检测到 1 张可见移动端记录卡 .jg-mobile-record-card`
    ).toBeGreaterThan(0);
    expect(
      report.mobileCardValues.length,
      `${contextLabel}: 预期至少检测到 1 个移动端记录卡关键值`
    ).toBeGreaterThan(0);
    for (const val of report.mobileCardValues) {
      expect(
        val.fontSize,
        `${contextLabel}: 移动端记录卡关键值 (${val.selector}: "${val.text}") 计算字号 (${val.fontSize}px) 不得低于 14px`
      ).toBeGreaterThanOrEqual(14);
    }
    expect(
      report.mobileCardLabels.length,
      `${contextLabel}: 预期至少检测到 1 个移动端记录卡标签`
    ).toBeGreaterThan(0);
    for (const label of report.mobileCardLabels) {
      expect(
        label.fontSize,
        `${contextLabel}: 移动端记录卡标签 (${label.selector}: "${label.text}") 计算字号 (${label.fontSize}px) 不得低于 12px`
      ).toBeGreaterThanOrEqual(12);
    }
  }

  if (expectSingleLineTruncated) {
    expect(
      report.singleLineTruncated.length,
      `${contextLabel}: 预期至少检测到 1 个可见单行截断文本元素`
    ).toBeGreaterThan(0);
  }
  for (const item of report.singleLineTruncated) {
    expect(
      item.ratio,
      `${contextLabel}: 单行截断文本 (${item.className}: "${item.text}") 行高比 (${item.lineHeight}/${item.fontSize}=${item.ratio}) 不得低于 1.24 防降部裁切`
    ).toBeGreaterThanOrEqual(1.24);
  }
}

test("typography geometry sentinels enforce mobile single-line amounts, readable card sizes, descender clearance, and zero font-load CLS", async ({ page }) => {
  await page.addInitScript(() => {
    const win = window as unknown as {
      __jgClsScore?: number;
      __jgClsEntries?: Array<{
        value: number;
        startTime: number;
        sources?: Array<{
          el: string | null;
          prev: { x: number; y: number; w: number; h: number } | null;
          curr: { x: number; y: number; w: number; h: number } | null;
        }>;
      }>;
    };
    win.__jgClsScore = 0;
    win.__jgClsEntries = [];
    if (typeof PerformanceObserver === "undefined") return;
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const shift = entry as PerformanceEntry & {
            value?: number;
            hadRecentInput?: boolean;
            sources?: Array<{
              node?: Element | null;
              previousRect?: DOMRectReadOnly;
              currentRect?: DOMRectReadOnly;
            }>;
          };
          if (!shift.hadRecentInput && typeof shift.value === "number") {
            win.__jgClsScore = (win.__jgClsScore ?? 0) + shift.value;
            win.__jgClsEntries?.push({
              value: Math.round(shift.value * 10000) / 10000,
              startTime: Math.round(shift.startTime),
              sources: (shift.sources ?? []).slice(0, 4).map((source) => ({
                el: source.node
                  ? `${source.node.tagName}.${String(source.node.className ?? "").slice(0, 48)}`
                  : null,
                prev: source.previousRect
                  ? {
                      x: Math.round(source.previousRect.x),
                      y: Math.round(source.previousRect.y),
                      w: Math.round(source.previousRect.width),
                      h: Math.round(source.previousRect.height)
                    }
                  : null,
                curr: source.currentRect
                  ? {
                      x: Math.round(source.currentRect.x),
                      y: Math.round(source.currentRect.y),
                      w: Math.round(source.currentRect.width),
                      h: Math.round(source.currentRect.height)
                    }
                  : null
              }))
            });
          }
        }
      });
      observer.observe({ type: "layout-shift", buffered: true });
    } catch {
      // Non-Chromium engines may not expose layout-shift observer.
    }
  });

  await page.route((url) => url.pathname.startsWith("/api/"), (route) => route.fulfill({ json: {} }));
  await page.route("**/api/approval-delegations/user-options", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify([]) })
  );
  await page.route("**/api/auth/login", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        user: {
          id: "e2e-user",
          name: "E2E 用户",
          phone: "13900000000",
          mustChangePassword: false,
          roleKeys: ["contract_director", "contract_staff", "project_manager"],
          globalRoleKeys: ["contract_director", "contract_staff", "project_manager"]
        },
        tokens: { accessToken: "e2e-access-token", refreshToken: "e2e-refresh-token", expiresIn: 900 }
      })
    })
  );
  await routeCoreDetailMocks(page);
  await mockApprovalProgress(page, [
    { businessType: "contract_version", businessId: "contract-version-e2e" },
    { businessType: "contract_archive", businessId: "contract-version-e2e" },
    { businessType: "settlement", businessId: "settlement-e2e" },
    { businessType: "settlement_archive", businessId: "settlement-e2e" },
    { businessType: "payment_request", businessId: "FK-E2E-001" },
    { businessType: "project_fund_plan", businessId: "plan-typo-1" }
  ]);
  await page.route((url) => url.pathname === "/api/me/work-items", (route) =>
    route.fulfill({
      json: {
        generatedAt: "2026-12-26T08:00:00.000Z",
        visibleProjectCount: 1,
        queues: {
          pending: [
            {
              id: "wi-typo-1",
              queue: "pending",
              businessType: "payment_request",
              businessId: "FK-TYPO-001",
              businessCode: "FK-TYPO-2026-0001",
              title: "西山区市政钢筋第 2 期进度款付款审批",
              projectName: "西山区草海片区市政配套工程",
              payeeName: "云南建工钢材供应链有限公司",
              handlerName: "王经办",
              applicantName: "王经办",
              amountText: "¥12,805,000.00",
              currentNode: "合同主管审批",
              currentHandlerNames: ["合同主管"],
              currentHandlerMode: "single",
              statusLabel: "审批中",
              stayedText: "已停留 2 小时",
              submittedAt: "2026-12-26T06:00:00.000Z",
              nextAction: "前往办理",
              targetPath: "/付款管理/FK-TYPO-001",
              tone: "primary",
              canHandle: true
            }
          ],
          blocked: [],
          started: [],
          drafts: []
        },
        approvalCenter: {
          pendingApproval: [
            {
              id: "ac-typo-1",
              queue: "pending",
              businessType: "payment_request",
              businessId: "FK-TYPO-001",
              businessCode: "FK-TYPO-2026-0001",
              title: "西山区市政钢筋第 2 期进度款付款审批",
              projectName: "西山区草海片区市政配套工程",
              payeeName: "云南建工钢材供应链有限公司",
              handlerName: "王经办",
              applicantName: "王经办",
              amountText: "¥12,805,000.00",
              currentNode: "合同主管审批",
              currentHandlerNames: ["合同主管"],
              currentHandlerMode: "single",
              statusLabel: "审批中",
              stayedText: "已停留 2 小时",
              submittedAt: "2026-12-26T06:00:00.000Z",
              nextAction: "前往办理",
              targetPath: "/付款管理/FK-TYPO-001",
              tone: "primary",
              canHandle: true
            }
          ],
          startedByMe: [],
          handledByMe: [],
          delegatedToMe: [],
          overdueReminder: []
        }
      }
    })
  );
  await page.route((url) => url.pathname === "/api/project-fund-plans/create-capability", (route) =>
    route.fulfill({
      json: {
        canCreate: true,
        eligibleProjects: [{ id: "proj-typo-1", code: "GC-2026-001", name: "西山区草海片区市政配套工程" }]
      }
    })
  );
  await page.route((url) => url.pathname === "/api/project-fund-plans", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: "plan-typo-1",
            code: "ZJJH-2026-0001",
            projectId: "proj-typo-1",
            projectName: "西山区草海片区市政配套工程",
            title: "草海片区 2026-12 第 4 周资金计划",
            periodType: "weekly",
            periodStartDate: "2026-12-21",
            periodEndDate: "2026-12-27",
            status: "in_approval",
            ourCompanyTotalCents: "1280500000",
            affiliateTotalCents: "360000000",
            itemCount: 2,
            createdByUserName: "李项目经理",
            updatedAt: "2026-12-26T08:00:00.000Z"
          }
        ],
        nextCursor: null
      }
    })
  );
  await page.route((url) => url.pathname === "/api/project-fund-plans/plan-typo-1", (route) =>
    route.fulfill({
      json: {
        plan: {
          id: "plan-typo-1",
          code: "ZJJH-2026-0001",
          projectId: "proj-typo-1",
          projectName: "西山区草海片区市政配套工程",
          title: "草海片区 2026-12 第 4 周资金计划",
          periodType: "weekly",
          periodStartDate: "2026-12-21",
          periodEndDate: "2026-12-27",
          status: "in_approval",
          ourCompanyTotalCents: "1280500000",
          affiliateTotalCents: "0",
          hideAffiliateSection: true,
          submissionCount: 1,
          currentApprovalInstanceId: null,
          createdByUserName: "李项目经理",
          remark: "本周优先支付主体钢材进度款",
          voidReason: null,
          voidedAt: null,
          updatedAt: "2026-12-26T08:00:00.000Z"
        },
        ourCompanyItems: [
          {
            id: "plan-item-1",
            lineNo: 1,
            paymentSubjectType: "our_company",
            sourceType: "signed_settlement",
            contractId: "HT-E2E-001",
            contractVersionId: "contract-version-e2e",
            affiliateContractLedgerId: null,
            affiliateContractFactId: null,
            settlementId: "settlement-e2e",
            signedSettlementId: null,
            affiliateSettlementFactId: null,
            contractTypeKeySnapshot: "material_purchase",
            contractNameSnapshot: "西山区草海片区市政配套钢材采购框架合同",
            payeeNameSnapshot: "云南建工钢材供应链有限公司",
            plannedPayerAccountScopeKey: "company:co-1",
            plannedPayerAccountNameSnapshot: "云南建工总公司基本户",
            requestedAmountCents: "1280500000",
            paymentMatter: "主体工程第 2 期钢筋进度款",
            amountCalculationExplanation: "按已确认结算单全额安排",
            remark: "本周急付",
            paymentRequestId: null,
            paymentRequestCode: null,
            paymentRequestStatus: "approval_pending",
            paidAmountCents: "0",
            remainingWithdrawnCents: null,
            lastPaymentRequestId: null,
            maxPayableCents: "1500000000"
          }
        ],
        affiliateItems: [],
        accountSubtotals: [
          {
            scopeKey: "company:co-1",
            accountName: "云南建工总公司基本户",
            itemCount: 1,
            plannedAmountCents: "1280500000"
          }
        ],
        balancePreview: {
          balanceVisibility: "hidden",
          accountBalances: null,
          affiliateFunds: null
        },
        availableActions: {
          canEdit: false,
          canSubmit: false,
          canWithdraw: false,
          canDeleteOrVoid: false,
          canApprove: false,
          canReject: false,
          canPreviewPdf: false,
          canDownloadPdf: false
        },
        approvalProgress: null,
        rejectionBanner: null
      }
    })
  );
  await page.route((url) => url.pathname === "/api/approval-insights/risk-summary", (route) =>
    route.fulfill({
      json: {
        businessType: "contract",
        businessId: "HT-E2E-001",
        businessCode: "HT-E2E-001",
        title: "E2E 钢材采购合同风控摘要",
        projectName: "西山区草海片区市政配套工程",
        amountCents: "12345678900",
        amountLabel: "合同金额",
        metrics: [
          { key: "settled", label: "累计已结算", valueCents: "8765432100", tone: "default" },
          { key: "paid", label: "累计已实付", valueCents: "5432109800", tone: "success" }
        ],
        progress: null,
        completeness: {
          archiveStatus: "complete",
          archiveLabel: "已归档确认",
          invoiceStatus: "not_required",
          invoiceLabel: "暂无需发票"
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
    })
  );
  await mockRead(page, "/api/projects", [
    { id: "proj-typo-1", code: "GC-2026-001", name: "西山区草海片区市政配套工程" }
  ]);
  await mockRead(page, "/api/external-contract-applications", []);
  await mockRead(page, "/api/projects/owner-contracts/ledger", {
    contracts: [],
    summary: { effectiveFixedTotalCents: "0" }
  });
  await mockRead(page, "/api/contract-relationship-ledger", {
    rows: [],
    totals: [],
    companies: [],
    asOf: "2026-12-26",
    readAt: "2026-12-26T08:00:00Z"
  });
  await page.route((url) => url.pathname === "/api/settlements/workbench-unified", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            rowKey: "signed_contract_settlement:settle-typo-1",
            recordKind: "signed_contract_settlement",
            entityId: "settle-typo-1",
            settlementId: "settle-typo-1",
            sourceMode: "signed_settlement",
            sourceModeLabel: "已签结算登记",
            relationship: "inside",
            relationshipLabel: "表内下游",
            direction: "positive",
            code: "JS-TYPO-2026-0001",
            title: "西山区草海片区市政配套钢材采购框架合同 12月已签结算",
            period: "2026-12",
            projectId: "proj-typo-1",
            projectName: "西山区草海片区市政配套工程",
            projectContractingMode: "external_construction_enterprise",
            contractKind: "downstream",
            contractId: "contract-typo-1",
            contractNo: "HT-TYPO-2026-0001",
            contractName: "西山区草海片区市政配套钢材采购框架合同",
            signingParty: "昆明建工总包有限公司",
            counterparty: "云南建工钢材供应链有限公司",
            settlementCategory: "progress",
            settlementCategoryLabel: "进度结算",
            amountCents: "1280500000",
            amountYuan: "12805000.0000",
            amountDisplay: "¥12,805,000.00",
            payableAmountYuan: "12805000.0000",
            retentionWithheldYuan: "0.0000",
            deductionAmountYuan: "0.0000",
            status: "pending_review",
            statusLabel: "待合同主管复核",
            bucket: "in_progress",
            stage: "pending_review",
            stageLabel: "待合同主管复核",
            currentHandlerLabel: "合同主管",
            isMyTurn: true,
            returnReason: null,
            ownerUserId: "u-staff",
            ownerName: "合同经办",
            createdAt: "2026-12-26T08:00:00.000Z",
            updatedAt: "2026-12-26T08:00:00.000Z",
            targetPath: "/结算工作台/已签登记?projectId=proj-typo-1&settlementId=settle-typo-1",
            primaryActionLabel: "去复核",
            canDeleteDraft: false,
            draftRevision: 1
          }
        ],
        meta: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
        viewCounts: { in_progress: 1, my_drafts: 0, returned_for_revision: 0, ended: 0 },
        stageCounts: {
          pending_review: 1,
          pending_confirm: 0,
          legacy_in_progress: 0,
          returned_for_revision: 0
        },
        effectiveCrossCount: {
          canReadLedger: true,
          effectiveTotal: 1,
          effectiveByCategory: { inside: 1, outside: 0, upward: 0, owner: 0 },
          unclassifiedCount: 0
        }
      }
    })
  );
  await page.route((url) => url.pathname === "/api/settlements/ledger-cross-counts", (route) =>
    route.fulfill({
      json: {
        effectiveTotal: 1,
        effectiveByCategory: { inside: 1, outside: 0, upward: 0, owner: 0 },
        unclassifiedCount: 0,
        inProgressTotal: 1,
        inProgressByStage: { pending_review: 1, pending_confirm: 0, legacy_in_progress: 0 }
      }
    })
  );
  await page.route((url) => url.pathname === "/api/settlements/workbench", (route) =>
    route.fulfill({
      json: {
        rows: [
          {
            id: "settle-typo-1",
            projectId: "proj-typo-1",
            settlementNo: "JS-TYPO-2026-0001",
            contractNo: "HT-TYPO-2026-0001",
            contractName: "西山区草海片区市政配套钢材采购框架合同",
            counterparty: "云南建工钢材供应链有限公司",
            project: "西山区草海片区市政配套工程",
            period: "2026-12",
            amount: "¥12,805,000.00",
            paymentTermsVersion: "v1",
            currentNode: "待归档确认",
            nodeTone: "primary",
            ownerDepartment: "合同部",
            pendingOwner: "合同主管",
            stalledFor: "1 天",
            returnReason: "—",
            nextAction: "查看详情",
            updatedAt: "2026-12-26",
            lifecycleKind: "formal",
            revision: 1,
            lifecycleUpdatedAt: "2026-12-26T08:00:00.000Z"
          }
        ],
        view: "formal_ledger",
        summary: { formal_ledger: 1, my_drafts: 0, returned_for_revision: 0, ended: 0 },
        meta: { page: 1, pageSize: 20, total: 1, totalPages: 1 }
      }
    })
  );
  await page.route((url) => url.pathname === "/api/contracts/workbench-unified", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            rowKey: "contract_version:cv-typo-1",
            recordKind: "contract_version",
            contractId: "contract-typo-1",
            entityId: "cv-typo-1",
            relationship: "inside",
            relationshipLabel: "表内合同",
            sourceMode: "new_approval",
            sourceModeLabel: "新签送审",
            code: "HT-TYPO-2026-0001",
            name: "西山区草海片区市政配套钢材采购框架合同",
            versionNo: 1,
            isSupplementOrChange: false,
            projectId: "proj-typo-1",
            projectName: "西山区草海片区市政配套工程",
            projectContractingMode: "affiliated",
            partyAName: "昆明建工总包有限公司",
            partyBName: "云南建工钢材供应链有限公司",
            amountYuan: "36800000.0000",
            amountDisplay: "¥36,800,000.00",
            status: "in_approval",
            statusLabel: "审批中",
            bucket: "in_progress",
            stage: "in_approval",
            stageLabel: "审批中",
            currentHandlerLabel: "合同主管（审批中）",
            isMyTurn: true,
            returnReason: null,
            ownerUserId: "u-staff",
            ownerName: "合同经办",
            createdAt: "2026-12-26T08:00:00.000Z",
            updatedAt: "2026-12-26T08:00:00.000Z",
            targetPath: "/合同管理/contract-typo-1?versionId=cv-typo-1",
            primaryActionLabel: "去审批",
            canDeleteDraft: false,
            draftRevision: 1,
            endedAt: null,
            retentionProtected: false,
            canToggleRetention: false,
            canInitiatePayment: false
          }
        ],
        meta: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
        viewCounts: { in_progress: 1, my_drafts: 0, returned_for_revision: 0, ended: 0 },
        stageCounts: {
          in_approval: 1,
          pending_seal: 0,
          pending_archive_upload: 0,
          pending_archive_confirm_or_confirm: 0,
          returned_for_revision: 0
        },
        effectiveCrossCount: {
          effectiveTotal: 1,
          effectiveByCategory: { inside: 1, outside: 0, upward: 0, owner: 0 },
          unclassifiedCount: 0
        }
      }
    })
  );

  // 哨兵 7：冷启动首屏与 document.fonts.ready 期间累积 layout-shift < 0.01
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "登录" })).toBeVisible();
  const coldFontCls = await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    );
    const win = window as unknown as {
      __jgClsScore?: number;
      __jgClsEntries?: Array<{ value: number; startTime: number }>;
    };
    const loadedFamilies = Array.from(document.fonts)
      .filter((font) => font.status === "loaded")
      .map((font) => font.family.replace(/["']/g, ""));
    return {
      score: Math.round((win.__jgClsScore ?? 0) * 10000) / 10000,
      entries: win.__jgClsEntries ?? [],
      loadedFamilies
    };
  });
  expect(
    coldFontCls.score,
    `冷启动首屏 /login 字体加载累积 CLS (${coldFontCls.score}, entries=${JSON.stringify(coldFontCls.entries)}) 不得 >= 0.01`
  ).toBeLessThan(0.01);

  // 登录并验证桌面单行截断降部与自托管字体就绪
  await page.getByPlaceholder("请输入手机号").fill("13900000000");
  await page.getByPlaceholder("请输入密码").fill("E2e@2026");
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page.getByRole("heading", { name: "首页" })).toBeVisible();

  await page.goto("/结算工作台?view=formal_ledger");
  await expect(page.getByRole("heading", { name: "结算工作台" })).toBeVisible();
  await expect(page.locator(".jg-mono-code").first()).toBeVisible();
  const workbenchFontState = await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    );
    const win = window as unknown as {
      __jgClsScore?: number;
      __jgClsEntries?: Array<{ value: number; startTime: number }>;
    };
    const loadedJgInter = Array.from(document.fonts).some(
      (font) => font.family.replace(/["']/g, "") === "JG Inter" && font.status === "loaded"
    );
    return {
      score: Math.round((win.__jgClsScore ?? 0) * 10000) / 10000,
      entries: win.__jgClsEntries ?? [],
      loadedJgInter
    };
  });
  expect(workbenchFontState.loadedJgInter, "自托管 JG Inter 字体应已完成加载").toBe(true);
  expect(
    workbenchFontState.score,
    `结算工作台首屏与字体加载累积 CLS (${workbenchFontState.score}, entries=${JSON.stringify(workbenchFontState.entries)}) 不得 >= 0.01`
  ).toBeLessThan(0.01);
  await assertTypographyGeometrySentinels(page, "/结算工作台 @ 1280x800", {
    checkMobileAmountNoWrap: false,
    expectSingleLineTruncated: true
  });

  // Wave 3A 桌面端守卫：审批中心桌面视口严禁双挂载移动端卡片 DOM
  await page.goto("/审批中心");
  await expect(page.getByRole("heading", { name: "审批中心" })).toBeVisible();
  await expect(page.locator(".approval-table-desktop")).toBeVisible();
  await expect(page.locator(".approval-mobile-cards")).toHaveCount(0);

  // 哨兵 5 & 6：390×844 移动端代表页金额不断行、零横向溢出、最小可读字号与单行截断降部检查
  await page.setViewportSize({ width: 390, height: 844 });

  await page.goto("/首页");
  await expect(page.getByRole("heading", { name: "首页" })).toBeVisible();
  await expect(page.locator(".home-item-cards .jg-mobile-record-card").first()).toBeVisible();
  const homeMobilePendingFontSize = await page
    .locator(".home-mobile-approval-card__count")
    .first()
    .evaluate((el) => parseFloat(window.getComputedStyle(el).fontSize));
  expect(homeMobilePendingFontSize, "首页移动端待办主数字计算字号不得低于 18px").toBeGreaterThanOrEqual(18);
  await assertTypographyGeometrySentinels(page, "/首页 @ 390x844", {
    expectMobileCards: true,
    expectSingleLineTruncated: true
  });

  await page.goto("/审批中心");
  await expect(page.getByRole("heading", { name: "审批中心" })).toBeVisible();
  await expect(page.locator(".approval-table-desktop")).toHaveCount(0);
  await expect(page.locator(".approval-mobile-cards .jg-mobile-record-card").first()).toBeVisible();
  await assertTypographyGeometrySentinels(page, "/审批中心 @ 390x844", {
    expectMobileCards: true,
    expectSingleLineTruncated: false
  });

  await page.goto("/项目资金计划");
  await expect(page.getByRole("heading", { name: "项目资金计划", exact: true })).toBeVisible();
  await expect(page.locator(".business-mobile-cards .jg-mobile-record-card.business-mobile-card").first()).toBeVisible();
  await assertTypographyGeometrySentinels(page, "/项目资金计划 (BusinessMobileCards) @ 390x844", {
    expectMobileCards: true,
    expectSingleLineTruncated: false
  });

  await page.goto("/项目资金计划/plan-typo-1");
  await expect(page.locator(".plan-mobile-cards .jg-mobile-record-card").first()).toBeVisible();
  await assertTypographyGeometrySentinels(page, "/项目资金计划/plan-typo-1 (PaymentPlanMobileItemCards) @ 390x844", {
    expectMobileCards: true,
    expectSingleLineTruncated: false
  });

  await page.goto("/结算工作台?view=formal_ledger");
  await expect(page.getByRole("heading", { name: "结算工作台" })).toBeVisible();
  await expect(page.locator(".jg-mobile-record-card").first()).toBeVisible();
  await assertTypographyGeometrySentinels(page, "/结算工作台 @ 390x844", {
    expectMobileCards: true,
    expectSingleLineTruncated: true
  });

  await page.goto("/合同工作台?view=in_progress");
  await expect(page.getByRole("heading", { name: "合同工作台" })).toBeVisible();
  await expect(page.locator(".jg-mobile-record-card").first()).toBeVisible();
  await assertTypographyGeometrySentinels(page, "/合同工作台 @ 390x844", {
    expectMobileCards: true,
    expectSingleLineTruncated: true
  });

  await page.goto("/合同管理/HT-E2E-001");
  await expect(page.locator(".jg-risk-card__hero-amount")).toBeVisible();
  await assertTypographyGeometrySentinels(page, "/合同管理/HT-E2E-001 @ 390x844", {
    expectMobileCards: false,
    expectSingleLineTruncated: true
  });
});

test("Phase 3 boss finance reports hub and slimmed 5-domain finance navigation render cleanly", async ({ page }) => {
  await routeCoreDetailMocks(page);
  await mockRead(page, "/api/finance-reports/counterparties", {
    generatedAt: "2026-12-18T00:00:00.000Z",
    summary: {
      counterpartyCount: 1,
      totalContractAmountYuan: "1000000.00",
      totalSettledYuan: "600000.00",
      totalPaidYuan: "450000.00",
      totalUnpaidPayableYuan: "150000.00",
      totalLegacyDebtOffsetYuan: "0.00",
      totalSpotBalanceYuan: "0.00",
      totalOutboundLoanReceivableYuan: "0.00",
      totalInboundAdvancePayableYuan: "0.00",
      totalUninvoicedYuan: "100000.00"
    },
    rows: [
      {
        counterpartyKey: "party:e2e-supplier",
        counterpartyName: "E2E 核心钢材供应商",
        projectCount: 2,
        contractCount: 2,
        contractAmountYuan: "1000000.00",
        settledYuan: "600000.00",
        paidCashYuan: "450000.00",
        paidLoanOffsetYuan: "0.00",
        paidTotalYuan: "450000.00",
        unpaidPayableYuan: "150000.00",
        legacyDebtOffsetYuan: "0.00",
        spotSupplierBalanceYuan: "0.00",
        outboundLoanReceivableYuan: "0.00",
        inboundAdvancePayableYuan: "0.00",
        invoicedYuan: "500000.00",
        uninvoicedYuan: "100000.00",
        hasBilateralActivity: false
      }
    ]
  });
  await mockRead(page, "/api/finance-reports/projects-overview", {
    generatedAt: "2026-12-18T00:00:00.000Z",
    summary: {
      projectCount: 1,
      totalOwnerIncomeYuan: "2000000.00",
      totalNonOperatingIncomeYuan: "0.00",
      totalConfirmedCostYuan: "1400000.00",
      totalOperatingProfitYuan: "600000.00",
      totalOwnerReceivedYuan: "1500000.00",
      totalAffiliateRetainedYuan: "0.00",
      totalExternalPaidYuan: "1200000.00",
      totalUnpaidPayableYuan: "200000.00",
      totalInternalBankNetPositionYuan: "300000.00"
    },
    rows: [
      {
        projectId: "proj-e2e-1",
        projectCode: "XM-2026-001",
        projectName: "E2E 市政总包示范项目",
        executionMode: "self_operated_general_contractor",
        executionModeLabel: "自营总包",
        ownerContractAmountYuan: "5000000.00",
        ownerSettledIncomeYuan: "2000000.00",
        nonOperatingIncomeYuan: "0.00",
        confirmedCostYuan: "1400000.00",
        legacyDebtOffsetYuan: "0.00",
        operatingProfitYuan: "600000.00",
        grossMarginPercent: "30.00",
        ownerReceivedYuan: "1500000.00",
        affiliateRetainedYuan: "0.00",
        externalPaidYuan: "1200000.00",
        unpaidPayableYuan: "200000.00",
        internalBankInflowYuan: "1500000.00",
        internalBankOutflowYuan: "1200000.00",
        internalBankNetPositionYuan: "300000.00",
        dataIncomplete: false
      }
    ]
  });
  await mockRead(page, "/api/finance-reports/companies-matrix", {
    generatedAt: "2026-12-18T00:00:00.000Z",
    companies: [
      {
        companyId: "co-a",
        companyName: "甲建设有限公司",
        registeredBalanceYuan: "800000.00",
        asOfDate: "2026-12-18",
        confirmedRevenueYuan: "2000000.00",
        confirmedCostYuan: "1400000.00",
        operatingProfitYuan: "600000.00",
        unpaidPayableYuan: "200000.00",
        invoicedYuan: "1200000.00",
        uninvoicedYuan: "200000.00",
        netInterCompanyReceivableYuan: "100000.00"
      }
    ],
    matrix: [],
    netPairs: []
  });
  await mockRead(page, "/api/finance-reports/company-overhead", {
    generatedAt: "2026-12-18T00:00:00.000Z",
    year: 2026,
    month: null,
    summary: {
      reimbursementExpenseYuan: "12000.00",
      generalProcurementYuan: "8000.00",
      bankFeeYuan: "350.00",
      cashReturnFeeYuan: "0.00",
      badDebtLossYuan: "0.00",
      totalOverheadExpenseYuan: "20350.00",
      nonOperatingIncomeYuan: "1000.00",
      netCompanyOverheadYuan: "19350.00"
    },
    monthlyRows: [],
    recentItems: []
  });

  await loginWithMockedAuth(page, ["chairman", "finance_director"], ["chairman", "finance_director"]);
  await expect(page.getByRole("heading", { name: "首页" })).toBeVisible();

  const nav = page.getByRole("navigation", { name: "业务导航", exact: true });
  await expect(nav.getByRole("link", { name: "财务报表中心", exact: true })).toBeVisible();
  await expect(nav.getByRole("link", { name: "内部银行总表", exact: true })).toBeVisible();

  await nav.getByRole("link", { name: "财务报表中心", exact: true }).click();
  await expect(page.getByRole("heading", { name: "财务报表中心" })).toBeVisible();
  await expect(page.getByText("E2E 核心钢材供应商")).toBeVisible();

  await page.goto("/财务报表中心?tab=projects");
  await expect(page.getByText("E2E 市政总包示范项目")).toBeVisible();

  await page.goto("/财务报表中心?tab=companies");
  await expect(page.getByText("甲建设有限公司").first()).toBeVisible();

  await page.goto("/财务报表中心?tab=overhead");
  await expect(page.getByText("19,350.00").first()).toBeVisible();
});
