import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { expectNoDocumentHorizontalOverflow } from "./helpers/responsive-assertions";

const date = "2026-12-04T01:20:00.000Z";
const reviewer = { id: "shell-reviewer", name: "审批档案验收员", phone: "13900000000" };
const workItem = {
  id: "approval-1", type: "approval", businessType: "payment_request", businessId: "payment-1",
  businessCode: "FK-202612-018", title: "科技园二期 · 材料款", projectName: "科技园二期",
  applicantName: "周晨", projectId: "project-1", amountText: "¥23,680.00",
  currentNode: "财务复核", stayedText: "1 小时", nextAction: "办理审批",
  targetPath: "/付款管理/payment-1", tone: "warning", canHandle: true, overdue: true
};
const archiveFile = {
  id: "archive-1", fileId: "file-1", documentNo: "DA-001", documentType: "合同",
  businessRef: "HT-001", project: "科技园二期", fileSource: "材料供货合同原件.pdf",
  fileSizeBytes: 1024, canDownload: true, disabledReason: null, archiveStatus: "已归档",
  statusTone: "success", uploadDepartment: "合同部", confirmedBy: "周晨", lastAction: date
};
const auditDownload = {
  id: "actual-1", occurredAt: date, actor: "周晨", action: "实际下载", actionKind: "download",
  fileName: archiveFile.fileSource, businessType: "合同", businessTarget: "HT-001",
  downloadReason: "合同核对", ipAddress: "127.0.0.1", auditNote: "已访问文件"
};
const duty = {
  value: "duty-spot", label: "零星材料申请 · 财务复核",
  actionKey: "spot_procurement.approve", resourceType: "spot_procurement_approval_duty"
};
const model = {
  generatedAt: date, visibleProjectCount: 1,
  queues: { pending: [workItem], blocked: [], started: [], drafts: [] },
  approvalCenter: { pendingApproval: [workItem], startedByMe: [], handledByMe: [], delegatedToMe: [], overdueReminder: [] },
  groups: []
};

async function useOriginalRoutes(page: Page, roleKeys = ["chairman", "super_admin", "finance_staff", "contract_staff"]) {
  const writes: Array<{ path: string; body: unknown }> = [];
  const reads: string[] = [];
  await page.route(url => url.pathname.startsWith("/api/"), async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.slice("/api".length);
    const json = (data: unknown) => route.fulfill({ json: data });
    if (path === "/auth/login") {
      return json({
        user: { ...reviewer, roleKeys, globalRoleKeys: roleKeys, mustChangePassword: false },
        tokens: { accessToken: "issue443-shell-acceptance", refreshToken: "issue443-shell-refresh", expiresIn: 900 }
      });
    }
    if (req.method() === "GET") reads.push(path + url.search);
    else writes.push({ path, body: req.postDataJSON() });
    switch (path) {
      case "/payments/payment-1":
        return json({
          id: "payment-1", title: "FK-202612-018 · 材料款原单", meta: [], baseInfo: [],
          approvalSteps: [], executionSteps: [], executionAllocations: [], executionCoverages: [],
          approvalTimeline: [], chainLinks: [], disabledReasons: [], traceRules: [],
          availableActions: [{ key: "download_file", label: "下载付款文件", kind: "normal", enabled: true }],
          evidenceFiles: [
            { recordId: "document-allowed", fileId: "payment-file", fileName: "付款申请材料.pdf",
              purpose: "付款申请单", mimeType: "application/pdf", sizeBytes: 1024, status: "archived",
              statusLabel: "已归档", uploadedByName: "周晨", uploadedAt: date, canDownload: true },
            { recordId: "document-denied", fileId: "payment-denied", fileName: "受限付款附件.pdf",
              purpose: "资料附件", mimeType: "application/pdf", sizeBytes: 512, status: "archived",
              statusLabel: "已归档", uploadedByName: "周晨", uploadedAt: date, canDownload: false,
              disabledReason: "当前岗位没有下载权限" }
          ]
        });
      case "/approval-progress": return json({ items: [], nextCursor: null });
      case "/me/work-items": return json(model);
      case "/projects": return json([{ id: "project-1", code: "P-001", name: "科技园二期" }]);
      case "/archives": return json({
        rows: [archiveFile, { ...archiveFile, id: "archive-2", fileId: "file-denied", documentNo: "DA-002",
          fileSource: "签收结算附件.pdf", canDownload: false, disabledReason: "当前账号无权下载该资料" }],
        summary: { total: 2, contractArchives: 1, settlementArchives: 1, paymentFiles: 0, pending: 0 }
      });
      case "/contracts":
      case "/settlements":
      case "/payments":
      case "/contract-relationship-ledger": return json({ rows: [], summary: {} });
      case "/approval-forms": return json({
        items: [{ id: "pdf-1", businessType: "payment_request", businessId: "payment-1", title: "付款审批单",
          code: "FK-202612-018", approvedAt: date, available: true, unavailableReason: null }],
        nextCursor: null
      });
      case "/approval-forms/payment_request/payment-1/capability": return json({ available: true });
      case "/approval-forms/payment_request/payment-1/download":
        return route.fulfill({ contentType: "application/pdf", body: "%PDF-1.7 retained approval" });
      case "/files/download-package-capability":
        expect(url.searchParams.get("fileIds")).toBe("file-1");
        return json({ availableActions: ["download_archive_package"], action: { key: "download_archive_package", enabled: true }, fileCount: 1, totalBytes: 1024 });
      case "/files/download-package":
        return route.fulfill({ contentType: "application/zip", body: "archive-download-fixture" });
      case "/audit-logs": return json({
        rows: [], summary: { total: 0, login: 0, approval: 0, file: 0, security: 0 }
      });
      case "/audit-logs/file-downloads": return json({
        rows: [auditDownload, { ...auditDownload, id: "ticket-1", action: "生成票据", actionKind: "ticket",
          fileName: "签收结算附件.pdf", downloadReason: "" }],
        summary: { total: 2, ticket: 1, downloaded: 1, missingReason: 1 }
      });
      case "/approval-delegations": return json([]);
      case "/approval-delegations/duty-options": return json([duty]);
      case "/approval-delegations/user-options": return json(url.searchParams.get("dutyId") === duty.value ? [{ id: "recipient-1", name: "周晨" }] : []);
      default: return route.fulfill({ status: 404, json: { message: "验收夹具中无该读模型" } });
    }
  });
  return { reads, writes };
}

async function login(page: Page, path: string) {
  await page.goto(path);
  await page.getByPlaceholder("请输入手机号").fill(reviewer.phone);
  await page.getByPlaceholder("请输入密码").fill("BrowserAcceptance@2026");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect.poll(() => decodeURIComponent(new URL(page.url()).pathname)).toBe(path);
}

async function screenshot(page: Page, name: string) {
  const folder = process.env.UI_SHELL_SCREENSHOT_DIR;
  if (!folder) return;
  await expectNoDocumentHorizontalOverflow(page);
  mkdirSync(folder, { recursive: true });
  await page.screenshot({ animations: "disabled", path: join(folder, name + ".png") });
}

test("手机资料库可直接选择文件并按原授权打包", async ({ page }) => {
  const state = await useOriginalRoutes(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "/资料库");
  await expect(page.getByRole("heading", { name: "资料库", exact: true })).toBeVisible();
  const denied = page.getByRole("checkbox", { name: "选择 签收结算附件.pdf" });
  const deniedCard = page.getByRole("article").filter({ has: denied });
  await deniedCard.locator(".t-checkbox").click();
  await expect(denied).toBeChecked();
  await expect(page.getByText("所选资料中有暂不可下载项，请取消选择后重试", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "打包下载", exact: true })).toBeDisabled();
  expect(state.writes).toEqual([]);
  await screenshot(page, "资料库-受限选择-390");
  await deniedCard.locator(".t-checkbox").click();
  const allowed = page.getByRole("checkbox", { name: "选择 材料供货合同原件.pdf" });
  await page.getByRole("article").filter({ has: allowed }).locator(".t-checkbox").click();
  await expect(allowed).toBeChecked();
  await page.getByRole("button", { name: "打包下载", exact: true }).click();
  await expect(page.getByText(/逐份校验当前单据可见权限/u)).toBeVisible();
  await screenshot(page, "资料库-打包确认-390");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "确认打包下载", exact: true }).click();
  expect((await download).suggestedFilename()).toBe("资料库打包.zip");
  expect(state.reads).toContain("/files/download-package-capability?fileIds=file-1");
  expect(state.writes).toEqual([{ path: "/files/download-package", body: { fileIds: ["file-1"] } }]);
});

test("审批单弹窗须填写用途和密码且先核准能力", async ({ page }) => {
  const state = await useOriginalRoutes(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "/审批单留存");
  await page.getByRole("button", { name: "下载 PDF", exact: true }).click();
  const reason = page.getByRole("textbox", { name: "留存用途" });
  const password = page.getByLabel("当前登录密码", { exact: true });
  const confirm = page.getByRole("dialog").getByRole("button", { name: "下载 PDF", exact: true });
  await expect(confirm).toBeDisabled();
  await screenshot(page, "审批单留存-PDF确认-390");
  await reason.fill(" ");
  await password.fill("BrowserAcceptance@2026");
  await expect(confirm).toBeDisabled();
  await reason.fill(" 公司财务纸质归档 ");
  const download = page.waitForEvent("download");
  await confirm.click();
  expect((await download).suggestedFilename()).toBe("审批单-payment-1.pdf");
  expect(state.reads).toContain("/approval-forms/payment_request/payment-1/capability");
  expect(state.writes).toEqual([{ path: "/approval-forms/payment_request/payment-1/download",
    body: { confirmationPassword: "BrowserAcceptance@2026", downloadReason: "公司财务纸质归档" } }]);
});

test("审计在手机区分票据和下载，并按真实文件字段筛选", async ({ page }) => {
  await useOriginalRoutes(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "/审计日志");
  await expect(page.getByRole("heading", { name: "文件下载审计记录" })).toBeVisible();
  const records = page.locator(".audit-cards").first();
  await expect(records.getByText("生成票据", { exact: true })).toBeVisible();
  await expect(records.getByText("实际下载", { exact: true })).toBeVisible();
  await page.getByPlaceholder("输入文件名").fill("材料供货");
  await page.getByRole("button", { name: "查询", exact: true }).click();
  await expect(records.getByText("材料供货合同原件.pdf", { exact: true })).toBeVisible();
  await expect(records.getByText("签收结算附件.pdf", { exact: true })).toBeHidden();
});

test("手机从审批中心进入原付款单并按附件权限显示下载", async ({ page }) => {
  const state = await useOriginalRoutes(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "/审批中心");
  await page.getByRole("button", { name: "打开原单及附件", exact: true }).click();
  await expect.poll(() => decodeURIComponent(new URL(page.url()).pathname)).toBe("/付款管理/payment-1");
  await page.getByRole("button", { name: "查看付款凭证资料", exact: true }).click();
  const evidence = page.getByRole("region", { name: "付款凭证资料", exact: true });
  await expect(evidence.getByText("付款申请材料.pdf", { exact: true })).toBeVisible();
  await expect(evidence.getByText("受限付款附件.pdf", { exact: true })).toBeVisible();
  await expect(evidence.getByRole("button", { name: "下载文件", exact: true })).toHaveCount(1);
  expect(state.writes).toEqual([]);
  await screenshot(page, "审批中心-原单附件-390");
});

test("委托新建仍从当前服务端职责选择其受托人", async ({ page }) => {
  const state = await useOriginalRoutes(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "/委托台账");
  await page.getByRole("button", { name: "新建临时委托", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新建临时委托", exact: true });
  await dialog.getByPlaceholder("选择待审批职责").click();
  await page.getByText(duty.label, { exact: true }).click();
  await dialog.getByPlaceholder("选择受托人").click();
  await page.getByText("周晨", { exact: true }).click();
  await expect(dialog.getByPlaceholder("选择受托人")).toHaveValue("周晨");
  expect(state.reads).toContain("/approval-delegations/user-options?dutyId=duty-spot");
  expect(state.writes).toEqual([]);
  await screenshot(page, "审批委托-新建临时委托-390");
});

test("财务员抽屉维持岗位可见范围，搜索结果回原资料入口", async ({ page }) => {
  await useOriginalRoutes(page, ["finance_staff"]);
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "/首页");
  await page.getByRole("button", { name: "打开导航" }).click();
  const drawer = page.getByRole("dialog", { name: "业务导航" });
  await expect(drawer.getByRole("link", { name: "审计日志", exact: true })).toHaveCount(0);
  await expect(drawer.getByRole("link", { name: "员工管理", exact: true })).toHaveCount(0);
  await expect(drawer.getByRole("link", { name: "系统配置", exact: true })).toBeVisible();
  await drawer.getByRole("link", { name: "全局搜索", exact: true }).click();
  await expect(page.getByText("资料 2 条", { exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: "搜索关键词" }).fill("DA-001");
  const result = page.getByRole("article").filter({ hasText: "DA-001" });
  await expect(result).toBeVisible();
  await expect(page.getByRole("article").filter({ hasText: "DA-002" })).toBeHidden();
  await result.getByRole("button", { name: "打开", exact: true }).click();
  await expect.poll(() => decodeURIComponent(new URL(page.url()).pathname)).toBe("/资料库");
});

test("三种尺寸核对七个原入口与移动抽屉", async ({ page }) => {
  test.setTimeout(90_000);
  await useOriginalRoutes(page);
  await login(page, "/首页");
  const routes = [
    ["/首页", "工作台", "科技园二期 · 材料款"],
    ["/全局搜索", "全局搜索", "搜索结果"],
    ["/资料库", "资料库", "可查看资料"],
    ["/审批中心", "审批中心", "科技园二期 · 材料款"],
    ["/审批单留存", "审批单留存", "付款审批单"],
    ["/委托台账", "审批委托台账", "我的委托"],
    ["/审计日志", "审计日志", "文件下载审计记录"]
  ] as const;
  for (const width of [1366, 820, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const [path, heading, content] of routes) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
      await expect(page.locator("#main-content").getByText(content, { exact: true }).filter({ visible: true }).first()).toBeVisible();
      await expectNoDocumentHorizontalOverflow(page);
      if (path === "/首页" && width < 1000) {
        const record = page.getByRole("article").filter({
          has: page.getByRole("heading", { name: content, exact: true })
        });
        await expect(record).toHaveCSS("border-top-style", "solid");
        await expect(record.getByRole("button", { name: "办理审批", exact: true })).toBeVisible();
      }
      await screenshot(page, path.slice(1) + "-" + width);
    }
  }
  await page.goto("/首页");
  const mobileNav = page.getByRole("navigation", { name: "常用工作导航" });
  await expect(mobileNav.getByRole("button", { name: "首页", exact: true })).toHaveAttribute("aria-current", "page");
  const opener = mobileNav.getByRole("button", { name: "全部业务", exact: true });
  await opener.click();
  const drawer = page.getByRole("dialog", { name: "业务导航" });
  await expect(drawer.getByRole("link").first()).toBeFocused();
  await screenshot(page, "业务导航-展开-390");
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
});
