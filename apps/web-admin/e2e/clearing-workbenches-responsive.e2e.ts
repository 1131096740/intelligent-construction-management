import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  expectBusinessContentWithinViewport,
  expectNoDocumentHorizontalOverflow,
  expectNoNestedHorizontalScrollers
} from "./helpers/responsive-assertions";

const viewports = [
  { width: 1366, height: 950 },
  { width: 820, height: 1050 },
  { width: 390, height: 844 }
];
const projectId = "test-project";
const recordedAt = "2026-10-15T09:30:00.000Z";
const cashCapabilities = { read: true, prepare: false, submit: false, attest: false, confirm: true, return: true };
const clearingCapabilities = { ...cashCapabilities, attest: true, reopen: false, availableActions: ["clearing.attest", "clearing.confirm"] };
const version = {
  id: "version-zero", versionNo: 1, workflowStatus: "submitted", amountCents: "0",
  evidenceLevel: "B", payableRef: null, payloadSnapshot: {}, createdAt: recordedAt
};
const clearingCase = {
  id: "case-1", projectId, constructionEnterpriseAssignmentId: "assignment-1",
  category: "management_fee", governedSubjectKey: "合成清分事项", status: "open", revision: 2,
  authoritativeGrossCapCents: "2800000", currencyCode: "CNY", updatedAt: recordedAt,
  events: [
    { id: "event-zero", kind: "estimated", workflowStatus: "submitted", revision: 1,
      currentVersionNo: 1, createdAt: recordedAt, versions: [version] },
    { id: "event-unknown", kind: "withheld", workflowStatus: "draft", revision: 1,
      currentVersionNo: 1, createdAt: recordedAt, versions: [] }
  ]
};
const entry = {
  id: "entry-1", sequenceNo: 1, revision: 1, entryKind: "establish",
  adjustsEntryId: null, amountCents: "450000", occurredAt: "2026-10-15",
  evidenceLevel: "B", evidenceFileId: "test-file", evidenceSha256: "fixture-only",
  status: "attested", fingerprint: "fixture-only", preparedByUserId: "preparer",
  submittedByUserId: "preparer", attestedByUserId: "witness", confirmedByUserId: null,
  confirmedAt: null, returnReason: null, replacements: []
};
const ownership = {
  fundHolderKind: "construction_enterprise",
  fundHolderId: "builder-version",
  basisKind: "written_evidence",
  basisBusinessIdOrEvidenceSha256: "original-basis"
};

function emptyBalances() {
  return {
    asOf: { businessDate: "2026-10-15" },
    integrity: { statusLabel: "待核对", moneyComplete: false, notices: [] },
    relationshipTotals: []
  };
}

async function login(page: Page) {
  await page.route((url) => url.pathname.startsWith("/api/"), async (route) => {
    const url = new URL(route.request().url());
    const fixtures: Record<string, unknown> = {
      "/api/auth/login": {
        user: { id: "fixture-finance", name: "验收财务", phone: "13900000000", mustChangePassword: false,
          roleKeys: ["finance_director"], globalRoleKeys: ["finance_director"] },
        tokens: { accessToken: "test-access", refreshToken: "test-refresh", expiresIn: 900 }
      },
      "/api/me/work-items": {
        generatedAt: recordedAt, visibleProjectCount: 1, queues: { pending: [], blocked: [], started: [] },
        approvalCenter: { pendingApproval: [], startedByMe: [], handledByMe: [], delegatedToMe: [], overdueReminder: [] }
      },
      "/api/approval-delegations/user-options": [],
      "/api/projects": [{ id: projectId, code: "TEST-443", name: "合成验收项目" }],
      [`/api/projects/${projectId}/operating-profile`]: {
        constructionEnterprise: { businessPartyVersionId: "builder-version", name: "合成施工企业" },
        participatingCompanies: []
      },
      "/api/contract-relationship-ledger": { readAt: recordedAt, companies: [], rows: [], totals: [], notice: "" },
      "/api/contract-bank-verifications": { rows: [], companies: [], canReview: false },
      "/api/contract-proxy-executions": { entries: [], sources: [], payers: [], observations: [], canReview: false },
      "/api/operating-projections/as-of": emptyBalances(),
      [`/api/operating-projections/project/${projectId}`]: emptyBalances(),
      "/api/clearing-cases/capabilities": clearingCapabilities,
      "/api/clearing-cases": [clearingCase],
      "/api/clearing-cases/case-1": clearingCase,
      "/api/affiliate-clearing-authorities/options": { options: [] },
      "/api/affiliate-clearing-authorities/allocation-options/case-1": { options: [] },
      "/api/global-invoices/capabilities": { create: false, correct: false },
      "/api/global-invoices": [],
      "/api/invoice-evidence-repair-impacts": [],
      "/api/company-entities": [],
      "/api/necessary-expense-reserves/workbench": { projectId, capabilities: cashCapabilities, reserves: [{
        id: "reserve-1", businessCode: "PRE-443", title: "现场收尾必要支出", reasonKind: "mandatory_closeout",
        basisSummary: "留存的收尾凭证", ...ownership, entries: [{ ...entry, reserveId: "reserve-1", reason: "收尾" }]
      }] },
      "/api/project-fund-disputes/workbench": { projectId, capabilities: cashCapabilities, disputes: [{
        id: "dispute-1", businessCode: "DIS-443", disputeKind: "upstream", counterpartyKind: "organization",
        counterpartyId: "counterparty-1", counterpartyNameSnapshot: "合成争议相对方", referenceCode: "BASIS-443",
        ...ownership, entries: [{ ...entry, disputeId: "dispute-1", disputeSummary: "材料价款争议",
          resolutionBasisSummary: null }]
      }] },
      "/api/payment-financial/entry/capability": {
        type: "payment_request", id: "pay-443", code: "PAY-443", status: "approved_pending_payment",
        title: "付款申请 PAY-443", guidance: "按原单处理",
        actions: [
          { key: "disabled", label: "登记实付", path: "/付款工作台", enabled: false, reason: "当前岗位不可办理" },
          { key: "open", label: "打开原单", path: "/付款工作台", enabled: true }
        ]
      }
    };
    if (Object.prototype.hasOwnProperty.call(fixtures, url.pathname)) {
      await route.fulfill({ json: fixtures[url.pathname] });
    } else {
      await route.fulfill({ status: 404, json: { message: "未登记的隔离测试接口" } });
    }
  });
  await page.goto("/login");
  await page.getByPlaceholder("请输入手机号").fill("13900000000");
  await page.getByPlaceholder("请输入密码").fill("E2e@2026");
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page).not.toHaveURL(/\/login(?:\?|$)/u);
}

async function checkFrame(page: Page, screenshotName: string) {
  await expectNoDocumentHorizontalOverflow(page);
  await expectNoNestedHorizontalScrollers(page);
  await expectBusinessContentWithinViewport(page);
  const folder = process.env.CLEARING_SCREENSHOT_DIR;
  if (folder) {
    mkdirSync(folder, { recursive: true });
    await page.screenshot({ path: path.join(folder, `${screenshotName}-${page.viewportSize()?.width}.png`), fullPage: true });
  }
}

test("清分在原入口保留零金额、未知金额和版本核验动作", async ({ page }) => {
  test.setTimeout(45_000);
  await login(page);
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await page.goto("/清分工作台");
    if (viewport.width === 390) {
      await expect(page.getByLabel("清分事项", { exact: true })).toBeEnabled();
      await page.locator("label").filter({ hasText: /^清分事项$/u }).locator(".t-select").click({ timeout: 8_000 });
      await page.locator(".t-select-option:visible").filter({ hasText: "合成清分事项" }).click({ timeout: 8_000 });
      const zeroEvent = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "预计" }) });
      const unknownEvent = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "暂扣" }) });
      await expect(zeroEvent.getByText("0.00", { exact: true })).toBeVisible();
      await expect(unknownEvent.getByText("—", { exact: true })).toBeVisible();
      await expect(zeroEvent.getByText("实名核验", { exact: true })).toBeVisible();
      await expect(zeroEvent.getByText("确认", { exact: true })).toHaveCount(0);
    } else {
      await page.getByText("合成清分事项", { exact: true }).click();
      await expect(page.getByRole("row").filter({ hasText: "实名核验" })).toContainText("0.00");
    }
    await expect(page.getByText("不可变版本时间线", { exact: true })).toBeVisible();
    await checkFrame(page, "clearing");
  }
});

for (const workflow of [
  { route: "/必要费用准备", title: "必要费用准备工作台", item: "现场收尾必要支出", screenshot: "reserve" },
  { route: "/一般争议资金", title: "一般争议资金工作台", item: "合成争议相对方", screenshot: "dispute" }
]) {
  test(`${workflow.title}展示当前持有主体、原证据和受控确认`, async ({ page }) => {
    test.setTimeout(45_000);
    await login(page);
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await page.goto(workflow.route);
      await expect(page.getByRole("heading", { name: workflow.title })).toBeVisible();
      if (viewport.width === 390) {
        const open = page.getByRole("button", { name: "查看事项" });
        await expect(open).toBeVisible();
        await checkFrame(page, workflow.screenshot);
        await open.click();
        await expect(page.getByText("合成施工企业", { exact: true })).toBeVisible();
        await expect(page.getByText("原资料已留存", { exact: true })).toBeVisible();
      }
      await expect(page.getByText(workflow.item, { exact: true }).filter({ visible: true })).toBeVisible();
      const confirm = page.getByRole("button", { name: "财务确认", exact: true });
      await expect(confirm).toBeVisible();
      await expect(page.getByRole("button", { name: "追加变化" })).toHaveCount(0);
      await checkFrame(page, viewport.width === 390 ? `${workflow.screenshot}-detail` : workflow.screenshot);
      await confirm.click();
      await expect(page.getByText("确认进入正式经营账", { exact: true })).toBeVisible();
      await expect(page.getByText(/不.*形成成本、应付或资金移动/u).last()).toBeVisible();
    }
  });
}

test("发票保留登记、分配和仅在授权时可执行的追加入口", async ({ page }) => {
  test.setTimeout(45_000);
  await login(page);
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await page.goto("/全局发票与清分分配");
    await expect(page.getByRole("heading", { name: "全局发票与清分分配" })).toBeVisible();
    await expect(page.getByLabel("发票类型", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "追加全局发票" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "追加清分分配" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "追加红字" })).toBeDisabled();
    await checkFrame(page, "invoice");
  }
});

test("更正入口显示授权动作，修改查询立即移除旧单动作", async ({ page }) => {
  test.setTimeout(45_000);
  await login(page);
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await page.goto("/更正中心");
    await expect(page.getByRole("heading", { name: "更正中心" })).toBeVisible();
    const code = page.getByLabel("业务单号", { exact: true });
    await code.fill("PAY-443", { timeout: 8_000 });
    await code.press("Enter");
    await expect(page.getByText("付款申请 PAY-443", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "登记实付" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "打开原单" })).toBeEnabled();
    await checkFrame(page, "correction");
    await code.fill("PAY-444");
    await expect(page.getByRole("button", { name: "打开原单" })).toHaveCount(0);
  }
});

test("已授权的发票分配使用所选清分版本和发票修订号提交一次", async ({ page }) => {
  await login(page);
  const confirmed = {
    ...version,
    id: "confirmed-version-correct",
    amountCents: "450000",
    confirmation: { confirmedAt: recordedAt, confirmedByUserId: "fixture-finance" }
  };
  await page.route((url) => url.pathname === "/api/clearing-cases", (route) => route.fulfill({ json: [{
    ...clearingCase,
    events: [{ ...clearingCase.events[0], workflowStatus: "confirmed", versions: [confirmed] }]
  }] }));
  await page.route((url) => url.pathname === "/api/global-invoices", (route) => route.fulfill({ json: [{
    id: "invoice-443", invoiceNumber: "000443", sellerName: "合成发票销售方", issueDate: "2026-10-15",
    totalAmountCents: "450000", revision: 4, status: "active", allocations: []
  }] }));
  const commands: unknown[] = [];
  await page.route((url) => url.pathname === "/api/invoice-clearing-allocations", async (route) => {
    commands.push(route.request().postDataJSON());
    await route.fulfill({ json: { id: "allocation-created", replayed: false } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/全局发票与清分分配");

  for (const [label, option] of [
    ["全局发票", "000443"],
    ["清分事项", "合成清分事项"],
    ["已确认清分版本", "第 1 版"]
  ]) {
    const select = page.locator("label").filter({ hasText: new RegExp(`^${label}$`, "u") }).locator(".t-select");
    await select.click({ timeout: 8_000 });
    await page.locator(".t-select-option:visible").filter({ hasText: option }).click({ timeout: 8_000 });
  }
  await page.getByLabel(/^分配金额（元）/u).fill("4500.00", { timeout: 8_000 });
  await page.getByRole("button", { name: "追加清分分配" }).click();
  await expect.poll(() => commands, { timeout: 6_000 }).toEqual([expect.objectContaining({
    invoiceRecordId: "invoice-443", clearingCaseId: "case-1", clearingEventVersionId: "confirmed-version-correct",
    expectedRevision: 4, amountCents: "450000"
  })]);
  await expect(page.getByText("清分发票分配已追加，可在下方业务选择中继续处理。", { exact: true }).first()).toBeVisible();
});
