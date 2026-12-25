import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { BusinessEntryFieldDefinition } from "@jiangkong/shared-domain";
import {
  expectBusinessContentWithinViewport,
  expectHorizontalScrollOwnerIfNeeded,
  expectNoDocumentHorizontalOverflow,
  expectNoNestedHorizontalScrollers
} from "./helpers/responsive-assertions";

const responsiveViewports = [
  { width: 1512, height: 982 },
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
  { width: 1180, height: 820 },
  { width: 1024, height: 768 },
  { width: 900, height: 768 },
  { width: 820, height: 1180 },
  { width: 390, height: 844 }
] as const;

const templateId = "settlement-template-1";
const fields: BusinessEntryFieldDefinition[] = [
  ["name", "模板名称"],
  ["code", "模板编码"],
  ["compatibleContractTypeKeys", "兼容合同类型"],
  ["compatibleAmountRoles", "兼容金额角色"],
  ["compatiblePricingModes", "兼容计价模式"],
  ["requiredColumns", "明细必填列"],
  ["evidenceRequiredColumns", "证据必填列"]
].map(([key, label], index) => ({
  key, label,
  description: label,
  example: "",
  type: index < 2 ? "text" : "multi_select",
  scope: "header",
  unit: "",
  precision: 0,
  required: index < 2,
  permissions: { view: ["contract_director"], edit: ["contract_director"] },
  bulk: { enabled: false, strategy: "replace" },
  excel: { column: label, paste: "single", errorLocation: "cell" },
  display: { formHint: label, gridColumn: label, mobilePriority: 1, readonlyText: label }
}));
const inspectionReport = {
  sheetName: "本期结算明细",
  columns: ["本期选择", "清单名称", "本期数量", "证据说明"],
  missingColumns: [],
  duplicateColumns: [],
  hasPrintArea: true,
  handlerSignatureRow: 20,
  reviewerSignatureRow: 21,
  blockingErrors: [],
  warnings: []
};

function templateVersion(
  id: string,
  versionNo: number,
  status: "draft" | "submitted" | "published",
  ready: boolean
) {
  return {
    id,
    settlementTemplateId: templateId,
    versionNo,
    status,
    draftRevision: versionNo,
    workbenchActions: {
      draft: ["save_draft", "inspect"],
      submitted: ["publish", "download_preview"],
      published: ["stop", "clone", "download_preview"]
    }[status],
    compatibleContractTypeKeys: ["material_purchase"],
    compatibleAmountRoles: ["included"],
    compatiblePricingModes: ["tax_inclusive"],
    columnSchema: { sheetName: "本期结算明细" },
    printRules: { requirePrintArea: true },
    evidenceRules: { requiredColumns: ["证据说明"] },
    anomalyRules: { rejectNegativeOrdinaryRows: true },
    inspectionReport: ready ? inspectionReport : null,
    inspectionRevision: ready ? versionNo : null,
    hasSourceXlsx: true,
    hasPreviewXlsx: ready,
    hasPreviewPdf: ready,
    changeSummary: null,
    publishedAt: status === "published" ? "2026-07-12T08:00:00.000Z" : null,
    stoppedAt: null,
    latestPreview: ready
      ? {
          id: `preview-${versionNo}`,
          status: "succeeded",
          sourceRevision: versionNo,
          errorMessage: null,
          hasPreviewXlsx: true,
          hasPreviewPdf: true
        }
      : null
  };
}

async function mockGovernanceSession(page: Page) {
  const versions = [
    templateVersion("template-version-draft", 3, "draft", false),
    templateVersion("template-version-submitted", 2, "submitted", true),
    templateVersion("template-version-published", 1, "published", true)
  ];
  const template = {
    id: templateId,
    name: "材料采购月度结算模板",
    code: "SETTLEMENT-MATERIAL",
    createdAt: "2026-07-10T08:00:00.000Z",
    updatedAt: "2026-07-12T08:00:00.000Z"
  };

  await page.route("**/api/auth/login", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        user: {
          id: "contract-director-1",
          name: "合同主管",
          phone: "13900000000",
          mustChangePassword: false,
          roleKeys: ["contract_director"],
          globalRoleKeys: ["contract_director"]
        },
        tokens: { accessToken: "access-token", refreshToken: "refresh-token", expiresIn: 900 }
      })
    })
  );
  await page.route((url) => url.pathname === "/api/me/work-items", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        generatedAt: new Date().toISOString(),
        visibleProjectCount: 0,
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
  await page.route(`**/api/settlement-templates/${templateId}?*`, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ template, versions })
    })
  );
  await page.route("**/api/settlement-templates", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify([{ ...template, versions }])
    })
  );
  await page.route("**/api/settlement-template-workbench/capability", (route) =>
    route.fulfill({
      json: {
        availableActions: ["create_template"],
        definition: {
          key: "settlement_template_version",
          entityType: "settlement_template_version",
          version: 2,
          name: "结算模板版本",
          rules: [],
          fields
        }
      }
    })
  );
  await page.route("**/api/settlement-template-workbench/templates?includeHistory=true", (route) =>
    route.fulfill({ json: [{ ...template, versions }] })
  );
  await page.route(`**/api/settlement-template-workbench/templates/${templateId}?includeHistory=true`, (route) =>
    route.fulfill({ json: { template, versions } })
  );
}

async function login(page: Page) {
  await page.goto("/login");
  await page.getByPlaceholder("请输入手机号").fill("13900000000");
  await page.getByPlaceholder("请输入密码").fill("E2e@2026");
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page).not.toHaveURL(/\/login(?:\?|$)/u);
}

test("全局合同主管可治理结算模板且敏感标识、动作门禁和响应式约束符合要求", async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await mockGovernanceSession(page);
  await page.setViewportSize({ width: 1440, height: 1100 });
  await login(page);

  await page.goto("/结算模板库");
  await expect(page.getByRole("heading", { name: "结算模板库" })).toBeVisible();
  expect(decodeURIComponent(new URL(page.url()).pathname)).toBe("/结算模板库");

  await page.getByRole("link", { name: "查看版本" }).click();
  await expect(page.getByRole("heading", { name: "材料采购月度结算模板" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "V1", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: "V3", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /生成 XLSX|下载|发布版本/u })).toHaveCount(0);
  await page.getByRole("button", { name: "返回模板库" }).click();
  await expect(page.getByRole("heading", { name: "结算模板库" })).toBeVisible();

  await page.goto("/结算模板库/新建");
  await expect(page).toHaveURL(/\/%E7%BB%93%E7%AE%97%E6%A8%A1%E6%9D%BF%E5%B7%A5%E4%BD%9C%E5%8F%B0\/%E6%96%B0%E5%BB%BA$|\/结算模板工作台\/新建$/u);
  await expect(page.getByRole("heading", { name: "新建结算模板" })).toBeVisible();
  await page.goto("/结算模板库");
  const workbenchList = page.waitForResponse("**/api/settlement-template-workbench/templates?includeHistory=true");
  await page.getByRole("button", { name: "进入模板工作台" }).click();
  await workbenchList;
  await expect(page.getByRole("heading", { name: "结算模板工作台" })).toBeVisible();

  await page.getByRole("button", { name: "新建结算模板" }).click();
  await expect(page.getByRole("heading", { name: "新建结算模板" })).toBeVisible();
  await expect(page.getByPlaceholder("模板名称", { exact: true })).toBeVisible();
  await expect(page.getByText(/fileId|downloadUrl|previewXlsxFileId|previewPdfFileId/u)).toHaveCount(0);
  await expect(page.locator('a[href*="/files/"]')).toHaveCount(0);
  await expect(page.getByText("选择 XLSX 模板源文件", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "返回模板工作台" }).click();
  await expect(page.getByRole("heading", { name: "结算模板工作台" })).toBeVisible();
  await page.getByRole("link", { name: "治理版本" }).click();
  await expect(page.getByRole("heading", { name: "结算模板治理" })).toBeVisible();
  await expect(page.getByText("草稿修订 R3", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "保存新修订" })).toBeVisible();
  await expect(page.getByRole("button", { name: "执行检查" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "生成 XLSX/PDF" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "提交发布" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "发布版本" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "停用版本" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "复制为新草稿" })).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("settlement-template-governance-1440x1100.png"),
    fullPage: true
  });

  const versionSelect = page.locator(".version-picker .t-select");
  await versionSelect.click();
  await page.locator(".t-select__dropdown:visible").getByText("V2 · 待发布", { exact: true }).click();
  await expect(page.getByRole("button", { name: "发布版本" })).toBeDisabled();
  await page.getByPlaceholder("发布时必须说明本版本变化").fill("发布前检查与样张已复核");
  await expect(page.getByRole("button", { name: "发布版本" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "停用版本" })).toHaveCount(0);

  await versionSelect.click();
  await page.locator(".t-select__dropdown:visible").getByText("V1 · 已发布", { exact: true }).click();
  await expect(page.getByRole("button", { name: "停用版本" })).toBeVisible();
  await expect(page.getByRole("button", { name: "复制为新草稿" })).toBeVisible();
  await expect(page.getByRole("button", { name: "保存新修订" })).toHaveCount(0);

  const screenshotDir = process.env.UI_RESPONSIVE_SCREENSHOT_DIR ?? testInfo.outputDir;
  for (const viewport of responsiveViewports) {
    await page.setViewportSize(viewport);
    await expect(page.getByRole("heading", { name: "结算模板治理" })).toBeVisible();
    await expectNoDocumentHorizontalOverflow(page);
    await expectNoNestedHorizontalScrollers(page);
    await expectBusinessContentWithinViewport(page);
    await page.screenshot({
      path: path.join(screenshotDir, `settlement-template-editor-${viewport.width}x${viewport.height}.png`),
      fullPage: true
    });
    if ([1280, 820, 390].includes(viewport.width)) {
      const inspection = page.locator(".inspection-layout");
      const contentFits = await inspection.evaluate(region => region.scrollWidth <= region.clientWidth + 1);
      expect(contentFits).toBe(true);
      await inspection.screenshot({
        path: path.join(screenshotDir, `settlement-template-preview-controls-${viewport.width}x${viewport.height}.png`)
      });
    }

    await page.goto("/结算模板工作台");
    await expect(page.getByRole("heading", { name: "结算模板工作台" })).toBeVisible();
    await expectNoDocumentHorizontalOverflow(page);
    await expectNoNestedHorizontalScrollers(page);
    const table = page.locator(".jg-table-region .t-table__content");
    if (await table.isVisible()) {
      await expectHorizontalScrollOwnerIfNeeded(table);
    }
    await page.screenshot({
      path: path.join(screenshotDir, `settlement-template-list-${viewport.width}x${viewport.height}.png`),
      fullPage: true
    });

    if ([1280, 820, 390].includes(viewport.width)) {
      await page.goto("/结算模板工作台/新建");
      await expect(page.getByRole("heading", { name: "新建结算模板" })).toBeVisible();
      await expect(page.getByPlaceholder("模板名称", { exact: true })).toBeVisible();
      await expectBusinessContentWithinViewport(page);
      await page.screenshot({
        path: path.join(screenshotDir, `settlement-template-create-${viewport.width}x${viewport.height}.png`),
        fullPage: true
      });

      await page.goto("/结算模板库/新建");
      await expect(page).toHaveURL(/\/%E7%BB%93%E7%AE%97%E6%A8%A1%E6%9D%BF%E5%B7%A5%E4%BD%9C%E5%8F%B0\/%E6%96%B0%E5%BB%BA$|\/结算模板工作台\/新建$/u);
      await expect(page.getByRole("heading", { name: "新建结算模板" })).toBeVisible();
      await expectBusinessContentWithinViewport(page);
      await page.screenshot({
        path: path.join(screenshotDir, `settlement-template-legacy-create-${viewport.width}x${viewport.height}.png`),
        fullPage: true
      });

      await page.goto("/结算模板库");
      const readonlyTemplateLink = page.getByRole("link", { name: "查看版本" });
      await expect(readonlyTemplateLink).toBeVisible();
      await expectBusinessContentWithinViewport(page);
      await page.screenshot({
        path: path.join(screenshotDir, `settlement-template-library-${viewport.width}x${viewport.height}.png`),
        fullPage: true
      });
      await readonlyTemplateLink.click();
      await expect(page.getByRole("heading", { name: "材料采购月度结算模板" })).toBeVisible();
      await expect(page.getByText("XLSX/PDF 均已留存", { exact: true }).filter({ visible: true })).toBeVisible();
      await expectBusinessContentWithinViewport(page);
      await page.screenshot({
        path: path.join(screenshotDir, `settlement-template-library-detail-${viewport.width}x${viewport.height}.png`),
        fullPage: true
      });
      await page.goto("/结算模板工作台");
    }
    await page.getByRole("link", { name: "治理版本" }).click();
  }
});
