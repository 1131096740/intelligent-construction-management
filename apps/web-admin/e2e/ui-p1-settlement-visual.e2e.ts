import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";
import {
  expectBusinessContentWithinViewport,
  expectHorizontalScrollOwnerIfNeeded,
  expectNoDocumentHorizontalOverflow,
  expectNoNestedHorizontalScrollers
} from "./helpers/responsive-assertions";
import { responsiveViewports } from "./helpers/responsive-viewports";

const screenshotDir = process.env.UI_P1_SETTLEMENT_SCREENSHOT_DIR
  ? resolve(process.env.UI_P1_SETTLEMENT_SCREENSHOT_DIR)
  : resolve("test-results/ui-p1-settlement-screenshots");

const ledgerBody = {
  items: [
    {
      rowKey: "legacy_settlement:JS-UI-001",
      recordKind: "legacy_settlement",
      entityId: "JS-UI-001",
      settlementId: "JS-UI-001",
      sourceMode: "legacy_system_settlement",
      sourceModeLabel: "旧系统在办结算",
      relationship: "inside",
      relationshipLabel: "表内下游",
      direction: "positive",
      code: "JS-UI-001",
      title: "JS-UI-001 · 科技园钢材采购",
      period: "2026年6月",
      projectId: "project-1",
      projectName: "科技园项目",
      projectContractingMode: "external_construction_enterprise",
      contractKind: "downstream",
      contractId: "contract-1",
      contractNo: "HT-UI-001",
      contractName: "科技园钢材采购",
      signingParty: "建工总包公司",
      counterparty: "城建物资公司",
      settlementCategory: "progress",
      settlementCategoryLabel: "进度结算",
      amountCents: "32000000",
      amountYuan: "320000.00",
      amountDisplay: "¥320,000.00",
      payableAmountYuan: "320000.00",
      retentionWithheldYuan: null,
      deductionAmountYuan: null,
      status: "in_approval",
      statusLabel: "审批中",
      bucket: "in_progress",
      stage: "legacy_in_progress",
      stageLabel: "旧流程在办",
      currentHandlerLabel: "预算主管",
      currentHandlerNames: ["预算主管"],
      currentHandlerMode: "single",
      isMyTurn: false,
      returnReason: null,
      ownerUserId: "ui-p1-settlement-user",
      ownerName: "合同经办",
      createdAt: "2026-07-14T01:00:00.000Z",
      updatedAt: "2026-07-14T01:20:00.000Z",
      targetPath: "/结算管理/JS-UI-001",
      primaryActionLabel: "查看详情",
      canDeleteDraft: false,
      draftRevision: null
    },
    {
      rowKey: "legacy_settlement:JS-UI-ARCHIVE",
      recordKind: "legacy_settlement",
      entityId: "JS-UI-ARCHIVE",
      settlementId: "JS-UI-ARCHIVE",
      sourceMode: "legacy_system_settlement",
      sourceModeLabel: "旧系统在办结算",
      relationship: "inside",
      relationshipLabel: "表内下游",
      direction: "positive",
      code: "JS-UI-ARCHIVE",
      title: "JS-UI-ARCHIVE · 产业园劳务合同",
      period: "2026年5月",
      projectId: "project-1",
      projectName: "产业园二期",
      projectContractingMode: "external_construction_enterprise",
      contractKind: "downstream",
      contractId: "contract-3",
      contractNo: "HT-UI-003",
      contractName: "产业园劳务合同",
      signingParty: "建工总包公司",
      counterparty: "产业园劳务班组",
      settlementCategory: "progress",
      settlementCategoryLabel: "进度结算",
      amountCents: "18000000",
      amountYuan: "180000.00",
      amountDisplay: "¥180,000.00",
      payableAmountYuan: "180000.00",
      retentionWithheldYuan: null,
      deductionAmountYuan: null,
      status: "approved_pending_archive",
      statusLabel: "待上传归档件",
      bucket: "in_progress",
      stage: "legacy_in_progress",
      stageLabel: "旧流程在办",
      currentHandlerLabel: "合同员",
      currentHandlerNames: ["合同员"],
      currentHandlerMode: "single",
      isMyTurn: true,
      returnReason: null,
      ownerUserId: "ui-p1-settlement-user",
      ownerName: "合同经办",
      createdAt: "2026-07-13T08:00:00.000Z",
      updatedAt: "2026-07-13T08:45:00.000Z",
      targetPath: "/结算管理/JS-UI-ARCHIVE",
      primaryActionLabel: "查看详情",
      canDeleteDraft: false,
      draftRevision: null
    },
    {
      rowKey: "signed_contract_settlement:JS-UI-003",
      recordKind: "signed_contract_settlement",
      entityId: "JS-UI-003",
      settlementId: "JS-UI-003",
      sourceMode: "signed_settlement",
      sourceModeLabel: "已签结算登记",
      relationship: "inside",
      relationshipLabel: "表内下游",
      direction: "positive",
      code: "JS-UI-003",
      title: "JS-UI-003 · 临建设施采购",
      period: "2026年4月",
      projectId: "project-1",
      projectName: "科技园项目",
      projectContractingMode: "external_construction_enterprise",
      contractKind: "downstream",
      contractId: "contract-4",
      contractNo: "HT-UI-004",
      contractName: "临建设施采购",
      signingParty: "建工总包公司",
      counterparty: "临建供应商",
      settlementCategory: "progress",
      settlementCategoryLabel: "进度结算",
      amountCents: null,
      amountYuan: "86000.0000",
      amountDisplay: "¥86,000.00",
      payableAmountYuan: "86000.0000",
      retentionWithheldYuan: null,
      deductionAmountYuan: null,
      status: "pending_review",
      statusLabel: "待合同主管复核",
      bucket: "in_progress",
      stage: "pending_review",
      stageLabel: "待合同主管复核",
      currentHandlerLabel: "合同主管",
      currentHandlerNames: ["合同主管"],
      currentHandlerMode: "single",
      isMyTurn: false,
      returnReason: null,
      ownerUserId: "ui-p1-settlement-user",
      ownerName: "合同经办",
      createdAt: "2026-07-12T03:00:00.000Z",
      updatedAt: "2026-07-12T03:30:00.000Z",
      targetPath: "/结算工作台/已签登记?projectId=project-1&settlementId=JS-UI-003",
      primaryActionLabel: "查看详情",
      canDeleteDraft: false,
      draftRevision: 1
    }
  ],
  meta: { page: 1, pageSize: 20, total: 3, totalPages: 1 },
  viewCounts: { in_progress: 3, my_drafts: 1, returned_for_revision: 0, ended: 0 },
  stageCounts: { pending_review: 1, pending_confirm: 0, legacy_in_progress: 2, returned_for_revision: 0 },
  effectiveCrossCount: {
    canReadLedger: true,
    effectiveTotal: 1,
    effectiveByCategory: { inside: 1, outside: 0, upward: 0, owner: 0 },
    unclassifiedCount: 0
  }
};

const approvalDetailBody = settlementDetail({
  id: "JS-UI-001",
  title: "JS-UI-001 · 6月材料结算单",
  status: "审批中",
  statusTone: "primary",
  nextAction: "预算负责人审批",
  actions: [
    action("download_approval_form", "下载结算单 PDF", "normal", false, "仅最终审批通过后可下载正式结算单"),
    action("generate_pdf_archive", "生成 PDF 归档", "normal", false)
  ],
  primaryAction: null,
  disabledReasons: ["旧结算审批已停止办理，历史记录可查"]
});

const archiveDetailBody = settlementDetail({
  id: "JS-UI-ARCHIVE",
  title: "JS-UI-ARCHIVE · 5月劳务结算单",
  status: "待上传归档件",
  statusTone: "warning",
  nextAction: "上传结算归档件",
  actions: [
    action("upload_archive", "上传结算归档件", "primary", true),
    action("download_approval_form", "下载最新审批 PDF", "normal", true),
    action("generate_pdf_archive", "生成 PDF 归档", "normal", true)
  ],
  primaryAction: "upload_archive",
  disabledReasons: []
});

test("captures the settlement P1.1 ledger and detail states", async ({ page }) => {
  test.setTimeout(180_000);
  page.setDefaultTimeout(15_000);
  mkdirSync(screenshotDir, { recursive: true });
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && /^(?:TypeError|ReferenceError|SyntaxError|RangeError|Error):/.test(message.text())) {
      pageErrors.push(message.text());
    }
  });

  let ledgerMode: "normal" | "failure" | "empty" = "normal";
  let pendingLoadingRoute: Route | null = null;

  await page.route("**/api/auth/login", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      user: {
        id: "ui-p1-settlement-user",
        name: "结算验收用户",
        phone: "13900000000",
        mustChangePassword: false,
        roleKeys: ["budget_director", "contract_staff", "project_manager"],
        globalRoleKeys: ["budget_director"]
      },
      tokens: { accessToken: "ui-p1-access", refreshToken: "ui-p1-refresh", expiresIn: 900 }
    })
  }));
  await page.route((url) => url.pathname === "/api/me/work-items", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      generatedAt: "2026-07-14T08:00:00.000Z",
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
  }));
  await page.route("**/api/approval-delegations/user-options", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify([{ id: "delegate-user", name: "预算员 李工" }])
  }));
  await page.route("**/api/projects", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify([{ id: "project-1", code: "P001", name: "科技园项目" }])
  }));
  await page.route("**/api/projects/project-1/settlement-drafts", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify([
      {
        id: "draft-tax-gap",
        projectId: "project-1",
        contractId: "contract-1",
        contractVersionId: "version-1",
        paymentTermsVersionId: "payment-terms-version-1",
        settlementTemplateVersionId: "settlement-template-version-1",
        code: "JS-DRAFT-001",
        periodLabel: "2026年7月",
        isFinal: false,
        finalCumulativeAmountCents: null,
        lines: [
          {
            sourceType: "contract_bill_row",
            contractBillRowId: "row-tax-gap",
            quantity: "1",
            sortOrder: 1
          }
        ],
        revision: 1,
        status: "draft",
        ownerUserId: "ui-p1-settlement-user",
        submittedSettlementId: null,
        submittedAt: null,
        createdAt: "2026-07-17T08:00:00.000Z",
        updatedAt: "2026-07-17T09:30:00.000Z"
      }
    ])
  }));
  await page.route("**/api/contracts/settlement-create-options?*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify([
      {
        contractId: "contract-1",
        contractVersionId: "version-1",
        contractNo: "HT-UI-001",
        contractName: "科技园钢材采购合同",
        counterparty: "城建物资公司",
        amountCents: "32000000",
        versionLabel: "v1",
        contractStatus: "effective",
        contractStatusLabel: "已生效",
        source: "system",
        sourceLabel: "系统合同",
        takeoverLevel: null,
        takeoverStatus: null,
        takeoverStatusLabel: null,
        historicalBalanceConfirmedAt: null,
        canCreateSettlement: true,
        settlementUnavailableReason: null,
        canCreatePayment: false,
        paymentUnavailableReason: "尚无生效结算",
        settlements: []
      }
    ])
  }));
  await page.route(
    "**/api/settlement-workbench/contract-versions/version-1/source-lines",
    (route) => route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        contractVersionId: "version-1",
        contractId: "contract-1",
        projectId: "project-1",
        contractAmountCents: "32000000",
        summary: {
          rowCount: 1,
          exceptionCount: 1,
          contractAmountCents: "32000000",
          settledAmountCents: "0",
          remainingAmountCents: "32000000"
        },
        rows: [
          {
            id: "row-tax-gap",
            itemName: "钢筋材料",
            submissionBlocker: {
              code: "missing_unit_price",
              message: "钢筋材料含税单价待确认"
            }
          }
        ]
      })
    })
  );
  await page.route("**/api/settlements/JS-UI-001", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify(approvalDetailBody)
  }));
  await page.route("**/api/settlements/JS-UI-ARCHIVE", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify(archiveDetailBody)
  }));
  await page.route("**/api/settlements/JS-UI-LOAD", (route) => {
    pendingLoadingRoute = route;
  });
  await page.route("**/api/settlements/workbench-unified*", (route) => {
    if (ledgerMode === "failure") {
      return route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ message: "结算台账服务暂时不可用" })
      });
    }
    if (ledgerMode === "empty") {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          items: [],
          meta: { page: 1, pageSize: 20, total: 0, totalPages: 0 },
          viewCounts: { in_progress: 0, my_drafts: 1, returned_for_revision: 0, ended: 0 },
          stageCounts: { pending_review: 0, pending_confirm: 0, legacy_in_progress: 0, returned_for_revision: 0 },
          effectiveCrossCount: {
            canReadLedger: true,
            effectiveTotal: 1,
            effectiveByCategory: { inside: 1, outside: 0, upward: 0, owner: 0 },
            unclassifiedCount: 0
          }
        })
      });
    }
    return route.fulfill({ contentType: "application/json", body: JSON.stringify(ledgerBody) });
  });

  await login(page);

  await page.goto("/结算工作台");
  await expect(page.getByRole("heading", { name: "结算工作台" })).toBeVisible();
  await expect(page.getByText(/共 3 条/)).toBeVisible();
  await expect(page.locator(".settlement-workbench-card .record-actions .t-link").filter({ hasText: "查看详情" })).toHaveCount(3);
  await captureRequiredViewports(page, "settlement-ledger", "settlement-ledger-normal");

  await page.setViewportSize({ width: 1440, height: 900 });
  ledgerMode = "failure";
  await page.goto("/结算工作台");
  await expect(page.getByText("结算工作台记录暂时无法读取")).toBeVisible();
  await expect(page.getByText("结算台账服务暂时不可用")).toBeVisible();
  await expect(page.getByRole("button", { name: "重新加载" })).toBeVisible();
  await capture(page, "settlement-ledger-failure-1440x900.png");

  ledgerMode = "empty";
  await page.goto("/结算工作台");
  await expect(page.getByText("办理中暂无记录")).toBeVisible();
  await expect(page.getByRole("link", { name: "已签结算登记", exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "新建结算", exact: true })).toHaveCount(0);
  await capture(page, "settlement-ledger-empty-1440x900.png");
  ledgerMode = "normal";

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/结算工作台");
  const workbenchCard = page.locator("li.settlement-record").filter({ hasText: "JS-UI-001" });
  await expect(workbenchCard).toContainText("¥320,000.00");
  await workbenchCard.getByRole("link", { name: "查看详情" }).click();
  await expect(page.getByRole("heading", { name: "6月材料结算单" })).toBeVisible();
  await expect(page.locator(".business-detail-header")).toContainText("结算金额");
  await expect(page.locator(".business-detail-header")).toContainText("¥320,000.00");
  await expect(page.locator(".overview-section").first()).not.toContainText("结算金额");
  await captureRequiredViewports(page, "settlement-detail", "settlement-detail-overview");

  await page.getByText("结算明细", { exact: true }).click();
  await expect(page.getByText("¥2,831.86", { exact: true })).toBeVisible();
  await expect(page.getByText("¥36,814.16", { exact: true })).toBeVisible();
  for (const viewport of responsiveViewports) {
    await page.setViewportSize(viewport);
    await expectNoDocumentHorizontalOverflow(page);
    await expectNoNestedHorizontalScrollers(page);
    await expectBusinessContentWithinViewport(page);
    await expectHorizontalScrollOwnerIfNeeded(page.locator(".table-panel .t-table__content"));
    await capture(
      page,
      `settlement-detail-tax-lines-${viewport.width}x${viewport.height}.png`
    );
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByText("流程办理", { exact: true }).click();
  await expect(page.getByRole("button", { name: "处理结算审批" })).toHaveCount(0);
  await expect(page.getByText("当前办理动作")).toBeVisible();
  await expect(page.getByText("旧结算审批已停止办理，历史记录可查", { exact: true })).toBeVisible();
  await capture(page, "settlement-detail-process-1440x900.png");

  await page.goto("/settlements/JS-UI-ARCHIVE");
  await page.getByRole("button", { name: "上传结算归档件" }).click();
  await expect(page.getByText("归档办理")).toBeVisible();
  await expect(page.locator(".action-group").filter({ hasText: "上传签章结算单" }).locator(".t-upload")).toBeVisible();
  await capture(page, "settlement-detail-evidence-1440x900.png");

  await page.goto("/settlements/JS-UI-LOAD");
  await expect(page.locator(".detail-loading-skeleton")).toBeVisible();
  await expect(page.getByRole("button", { name: "审计记录" })).toHaveCount(0);
  await capture(page, "settlement-detail-loading-1440x900.png");
  await (pendingLoadingRoute as Route | null)?.fulfill({
    contentType: "application/json",
    body: JSON.stringify(approvalDetailBody)
  });
  await expect(page.locator(".detail-loading-skeleton")).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test("renders frozen settlement entry history on desktop and 390px", async ({ page }) => {
  await page.route("**/api/approval-delegations/user-options", (route) => route.fulfill({
    contentType: "application/json", body: JSON.stringify([])
  }));
  await page.route("**/api/auth/login", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      user: {
        id: "ui-p1-settlement-user", name: "结算验收用户", phone: "13900000000",
        mustChangePassword: false,
        roleKeys: ["budget_director", "contract_staff", "project_manager"],
        globalRoleKeys: ["budget_director"]
      },
      tokens: { accessToken: "ui-p1-access", refreshToken: "ui-p1-refresh", expiresIn: 900 }
    })
  }));
  await page.route((url) => url.pathname === "/api/me/work-items", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      generatedAt: "2026-07-14T08:00:00.000Z", visibleProjectCount: 1,
      queues: { pending: [], blocked: [], started: [] },
      approvalCenter: { pendingApproval: [], startedByMe: [], handledByMe: [], delegatedToMe: [], overdueReminder: [] }
    })
  }));
  await page.route("**/api/settlements/JS-UI-001", (route) => route.fulfill({
    contentType: "application/json", body: JSON.stringify(approvalDetailBody)
  }));

  await login(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/settlements/JS-UI-001");
  await expect(page.getByRole("heading", { name: "提交记录" })).toBeVisible();
  await expect(page.locator(".business-entry-grid")).toHaveCount(2);
  await expect(page.locator(".entry-history__item p").nth(1)).toContainText("结算明细·现场调整");
  await expect(page.getByText("100.00", { exact: true })).toBeVisible();
  await expectNoDocumentHorizontalOverflow(page);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".business-entry-mobile-cards")).toHaveCount(2);
  const basicHistory = page.getByRole("region", { name: "结算基础信息移动业务卡片", exact: true });
  const lineHistory = page.getByRole("region", { name: "结算明细·现场调整移动业务卡片", exact: true });
  await expect(basicHistory.locator(".business-entry-field__label", { hasText: /^\s*结算编号\s*\*\s*$/ })).toBeVisible();
  await expect(basicHistory.locator(".business-entry-field__label", { hasText: /^\s*结算期间\s*\*\s*$/ })).toBeVisible();
  await expect(lineHistory.locator(".business-entry-field__label", { hasText: "调整原因" })).toBeVisible();
  for (const [history, fieldKey, value] of [
    [basicHistory, "code", "JS-UI-001"],
    [basicHistory, "periodLabel", "2026年6月"],
    [lineHistory, "name", "现场调整"],
    [lineHistory, "amountYuan", "100.00"],
    [lineHistory, "reason", "现场复核"]
  ] as const) {
    const field = history.locator(`[data-field="${fieldKey}"] input`);
    await field.scrollIntoViewIfNeeded();
    await expect(field).toBeVisible();
    await expect(field).toBeInViewport();
    await expect(field).toHaveValue(value);
    await expect(field).toBeDisabled();
  }
  await expectNoDocumentHorizontalOverflow(page);
  await expectBusinessContentWithinViewport(page);
  await capture(page, "settlement-detail-entry-history-390x844.png");
});

function settlementDetail(input: {
  id: string;
  title: string;
  status: string;
  statusTone: "default" | "primary" | "warning" | "danger" | "success";
  nextAction: string;
  actions: ReturnType<typeof action>[];
  primaryAction: string | null;
  disabledReasons: string[];
}) {
  return {
    id: input.id,
    settlementId: `record-${input.id}`,
    title: input.title,
    meta: [
      { label: "当前状态", value: input.status, tone: input.statusTone },
      { label: "关联合同版本", value: "合同 v1" },
      { label: "付款条款版本", value: "v1 随合同生效" },
      { label: "结算期间", value: input.id === "JS-UI-ARCHIVE" ? "2026年5月" : "2026年6月" },
      { label: "责任部门", value: "合同部" },
      { label: "下一步动作", value: input.nextAction, tone: input.statusTone }
    ],
    baseInfo: [
      { label: "结算编号", value: input.id },
      { label: "关联合同", value: "HT-UI-001 · 科技园钢材采购合同" },
      { label: "结算性质", value: "月度结算" },
      { label: "是否最终结算", value: "否" },
      { label: "结算金额", value: "¥320,000.00" },
      { label: "创建人", value: "项目经理 张工" }
    ],
    businessEntryHistory: [
      {
        sceneKey: "settlement_basic",
        target: { projectId: "project-1", entityType: "settlement", entityId: `record-${input.id}` },
        revision: 1,
        definitionVersion: 1,
        definition: {
          key: "settlement_basic",
          entityType: "settlement",
          version: 1,
          name: "结算基础信息",
          description: "本次结算的编号与期间。",
          rules: [],
          fields: [
            entryField("code", "结算编号", 1),
            entryField("periodLabel", "结算期间", 2)
          ]
        },
        values: { code: input.id, periodLabel: input.id === "JS-UI-ARCHIVE" ? "2026年5月" : "2026年6月" },
        frozenAt: "2026-07-14T08:30:00.000Z"
      },
      {
        sceneKey: "settlement_line",
        target: { projectId: "project-1", entityType: "settlement_line", entityId: `line-${input.id}` },
        revision: 1,
        definitionVersion: 1,
        definition: {
          key: "settlement_line",
          entityType: "settlement_line",
          version: 1,
          name: "结算明细·现场调整",
          description: "提交时冻结的结算明细。",
          rules: [],
          fields: [
            { ...entryField("name", "明细名称", 1), scope: "line" },
            { ...entryField("amountYuan", "金额（元）", 2), scope: "line" },
            { ...entryField("reason", "调整原因", 3), scope: "line", required: false }
          ]
        },
        values: { name: "现场调整", amountYuan: "100.00", reason: "现场复核" },
        frozenAt: "2026-07-14T08:30:01.000Z"
      }
    ],
    taxFactSummary: [
      { label: "发票类型", value: "增值税专用发票" },
      { label: "税率模式", value: "单一税率" },
      { label: "默认税率", value: "13%" },
      { label: "税务事实修订号", value: "第 3 版" }
    ],
    effectivenessSteps: [
      { label: "结算审批", status: input.status === "审批中" ? "处理中" : "已通过", tone: input.status === "审批中" ? "primary" : "success" },
      { label: "签字盖章归档上传", status: input.status === "审批中" ? "待开始" : "待上传", tone: input.status === "审批中" ? "default" : "warning" },
      { label: "合同部主管确认", status: "待处理", tone: "default" },
      { label: "结算生效", status: "未生效", tone: "default" }
    ],
    archiveResponsibilities: [
      "结算审批不经过董事长/总经理",
      "结算归档件由合同部成员上传",
      "归档由合同部主管确认",
      "财务只读取业务归档件"
    ],
    paymentRules: [
      {
        id: "payment-stage-1",
        stage: "当期结算款",
        ratio: "80%",
        accountPeriod: "30天",
        invoiceRequirement: "需提供发票",
        triggerCondition: "结算归档确认生效",
        paymentRequestStatus: "未开放"
      }
    ],
    settlementLines: [
      {
        id: "line-1",
        sourceType: "contract_bill_row",
        sourceLabel: "合同清单项",
        name: "钢筋材料",
        unit: "吨",
        quantity: "100",
        unitPrice: "¥3,200.00（含税）",
        taxInclusiveUnitPrice: "¥3,200.00",
        taxExclusiveUnitPrice: "¥2,831.86",
        taxRate: "13%",
        calculationMode: "normal_auto",
        amount: "¥320,000.00",
        amountCents: "32000000",
        taxInclusiveAmount: "¥320,000.00",
        taxExclusiveAmount: "¥283,185.84",
        taxAmount: "¥36,814.16",
        taxBreakdownNote: "按提交时冻结的合同税务事实计算",
        reason: "按验收数量结算",
        overageReason: "-",
        remark: "-"
      }
    ],
    payableCalculation: {
      items: [
        { label: "本期结算金额", value: "¥320,000.00" },
        { label: "本期可付金额", value: "¥256,000.00", tone: "success" },
        { label: "已申请付款", value: "¥0.00", tone: "default" },
        { label: "已实付金额", value: "¥0.00" },
        { label: "剩余可申请", value: "¥256,000.00", tone: "primary" }
      ],
      note: "剩余可申请按已核定可付金额扣减有效付款申请，提交付款申请时系统会再次校验。"
    },
    paymentBlockMessage: "结算尚未生效，暂不可创建付款申请；付款比例和账期按绑定的付款条款版本执行。",
    archiveFiles: [],
    approvalTimeline: [
      {
        id: "timeline-1",
        title: "发起结算审批",
        description: "项目经理已提交本期结算",
        operator: "张工",
        occurredAt: "2026-07-14T08:30:00.000Z",
        status: "completed",
        statusLabel: "已完成",
        tone: "success"
      }
    ],
    availableActions: input.actions,
    primaryAction: input.primaryAction,
    disabledReasons: input.disabledReasons,
    chainLinks: [
      { label: "关联合同", to: "/contracts/HT-UI-001" },
      { label: "付款申请", to: "/payments" },
      { label: "归档资料", to: "/archives" },
      { label: "审计日志", to: "/audit" }
    ]
  };
}

function entryField(key: string, label: string, order: number) {
  return {
    key,
    label,
    type: "text",
    order,
    scope: "header",
    description: label,
    example: "",
    unit: "",
    precision: 0,
    required: true,
    permissions: { view: ["contract_staff"], edit: ["contract_staff"] },
    bulk: { enabled: false, strategy: "replace" },
    excel: { column: label, paste: "single", errorLocation: "cell" },
    display: { formHint: label, gridColumn: label, mobilePriority: order, readonlyText: label }
  };
}

function action(
  key: string,
  label: string,
  kind: "primary" | "normal" | "danger",
  enabled: boolean,
  disabledReason: string | null = null
) {
  return { key, label, kind, enabled, disabledReason };
}

async function login(page: Page) {
  await page.goto("/login");
  await page.getByPlaceholder("请输入手机号").fill("13900000000");
  await page.getByPlaceholder("请输入密码").fill("UiP1@2026");
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page.getByRole("heading", { name: "首页" })).toBeVisible();
}

async function captureRequiredViewports(page: Page, compactPrefix: string, widePrefix: string) {
  for (const viewport of [...responsiveViewports, { width: 820, height: 1024 }]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => new Promise<void>((resolveFrame) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()));
    }));
    await expectNoDocumentHorizontalOverflow(page);
    await expectNoNestedHorizontalScrollers(page);
    await expectBusinessContentWithinViewport(page);
    const prefix = viewport.width === 1440 ? widePrefix : compactPrefix;
    await capture(page, `${prefix}-${viewport.width}x${viewport.height}.png`);
  }
}

async function capture(page: Page, fileName: string) {
  mkdirSync(resolve(screenshotDir, test.info().project.name), { recursive: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: resolve(screenshotDir, test.info().project.name, fileName),
    animations: "disabled"
  });
}
