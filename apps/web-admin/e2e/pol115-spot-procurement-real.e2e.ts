import { expect, test, type Locator, type Page } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";

import { gotoWithSingleWebKitInternalErrorRetry as gotoWithRetry } from "./support/playwright-navigation";

const entryEvents = new WeakMap<Page, object[]>();
const pendingEntryRequests = new WeakMap<Page, Map<object, { path: string; started: number; responseStatus?: number }>>();
const entryStarted = new WeakMap<Page, number>();
const processProbes = new WeakMap<Page, ReturnType<typeof setInterval>>();
function recordEntry(page: Page, event: object) {
  const events = entryEvents.get(page);
  if (!events) return;
  events.push({ elapsedMs: Date.now() - (entryStarted.get(page) ?? Date.now()), ...event });
  if (events.length > 60) events.shift();
}
function classifyBrowserError(message: string) {
  for (const [pattern, classification] of [
    [/network process crashed/i, "network-process-crashed"],
    [/WebKit encountered an internal error/i, "webkit-internal-error"],
    [/cancelled|canceled|aborted|ERR_ABORTED/i, "cancelled"],
    [/timed out|timeout/i, "timeout"],
    [/connection refused|ECONNREFUSED|ERR_CONNECTION_REFUSED/i, "connection-refused"],
    [/closed|destroyed/i, "target-closed"]
  ] as const) {
    if (pattern.test(message)) return classification;
  }
  return "other";
}
async function gotoWithSingleWebKitInternalErrorRetry(page: Page, path: string) {
  recordEntry(page, { phase: "goto-start", path });
  let attempt = 0;
  const response = await gotoWithRetry({ goto: async (url) => {
    attempt += 1;
    recordEntry(page, { phase: "goto-attempt", attempt });
    try { return await page.goto(url); }
    catch (error) {
      recordEntry(page, { phase: "goto-error", attempt, error: classifyBrowserError(error instanceof Error ? error.message : "") });
      throw error;
    }
  } }, path);
  recordEntry(page, { phase: "goto-complete", path });
  return response;
}
test.beforeEach(async ({ page }) => {
  const events: object[] = [];
  entryEvents.set(page, events);
  entryStarted.set(page, Date.now());
  const pending = new Map<object, { path: string; started: number; responseStatus?: number }>();
  pendingEntryRequests.set(page, pending);
  const record = (event: object) => recordEntry(page, event);
  if (process.env.CI && process.platform === "linux") {
    let previous = "";
    const sample = () => {
      try {
        const ids = readdirSync("/proc").filter((id) => /^\d+$/.test(id)).filter((id) => {
          try { return readFileSync(`/proc/${id}/comm`, "utf8").startsWith("WPENetworkProce"); }
          catch { return false; }
        }).map(Number).sort((left, right) => left - right);
        const current = JSON.stringify(ids);
        if (current !== previous) { previous = current; record({ networkProcessIds: ids }); }
      } catch { record({ networkProcessProbeUnavailable: true }); }
    };
    sample();
    processProbes.set(page, setInterval(sample, 500));
  }
  // 只记录路径和状态，不记录查询参数、请求头、响应体或凭据。
  const pathOf = (url: string) => new URL(url).pathname;
  page.on("request", (request) => pending.set(request, { path: pathOf(request.url()), started: Date.now() }));
  page.on("requestfinished", (request) => pending.delete(request));
  page.on("requestfailed", (request) => pending.delete(request));
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) record({ navigation: pathOf(frame.url()) });
  });
  page.on("requestfailed", (request) => record({
    failedRequest: pathOf(request.url()), resourceType: request.resourceType(), error: classifyBrowserError(request.failure()?.errorText ?? "")
  }));
  page.on("response", (response) => {
    const pendingRequest = pending.get(response.request());
    if (pendingRequest) pendingRequest.responseStatus = response.status();
    if (response.status() >= 400) record({ response: pathOf(response.url()), status: response.status() });
  });
  page.on("websocket", (socket) => {
    socket.on("socketerror", (error) => record({ socketError: classifyBrowserError(error) }));
    socket.on("framereceived", ({ payload }) => {
      try {
        const message = JSON.parse(String(payload)) as { type?: unknown };
        if (["connected", "full-reload", "update", "error"].includes(String(message.type))) {
          record({ viteMessageType: message.type });
        }
      } catch { /* Only classify Vite control messages; never retain socket contents. */ }
    });
  });
  page.on("pageerror", (error) => record({ pageError: error.name, error: classifyBrowserError(error.message) }));
  page.on("crash", () => record({ crashed: true }));
});

// 会话只记录是否存在，不输出其内容；页面来自隔离合成场景。
test.afterEach(async ({ page }, testInfo) => {
  clearInterval(processProbes.get(page));
  processProbes.delete(page);
  if (testInfo.status === testInfo.expectedStatus) return;
  const pending = [...(pendingEntryRequests.get(page)?.values() ?? [])]
    .slice(0, 40).map(({ path, started, responseStatus }) => ({ path, responseStatus: responseStatus ?? null, elapsedMs: Date.now() - started }));
  // Emit Node-side evidence even if a crashed page cannot answer the bounded probe.
  console.error("零采真实浏览器失败事件", JSON.stringify({ events: entryEvents.get(page), pending }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const state = await Promise.race([
      page.evaluate(() => ({
        path: window.location.pathname,
        title: document.title,
        readyState: document.readyState,
        sessionPresent: Boolean(localStorage.getItem("jiangkong-web-admin-auth")),
        pageText: document.getElementById("app")?.textContent?.slice(0, 2_000) ?? ""
      })).catch(() => ({ pageUnavailable: true })),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ pageProbeTimedOut: true }), 1_000); })
    ]);
    console.error("零采真实浏览器失败页面", JSON.stringify(state));
  } finally { clearTimeout(timer); }
});

type Session = { user: unknown; tokens: { accessToken: string; refreshToken: string } };

async function useSession(page: Page, session: Session) {
  await page.evaluate((value) => localStorage.setItem("jiangkong-web-admin-auth", JSON.stringify(value)), {
    user: session.user, accessToken: session.tokens.accessToken, refreshToken: session.tokens.refreshToken
  });
  recordEntry(page, { phase: "reload-session-start" });
  await page.reload();
  recordEntry(page, { phase: "reload-session-complete" });
}

async function openRefundPayment(page: Page, paymentId: string) {
  const [response] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === "GET" && response.url().endsWith(`/spot-procurement-payments/${paymentId}`)),
    gotoWithSingleWebKitInternalErrorRetry(page, `/零星材料付款/${paymentId}`)
  ]);
  expect(response.status()).toBe(200);
}

test("零采申请退回修订后完成两级审批，桌面与390窄屏回读冻结版本", async ({ page, context, request }, testInfo) => {
  const applicant = JSON.parse(process.env.POL115_BROWSER_SESSION!) as Session;
  const director = JSON.parse(process.env.POL115_SPOT_DIRECTOR_SESSION!) as Session;
  const manager = JSON.parse(process.env.POL115_SPOT_MANAGER_SESSION!) as Session;
  const label = testInfo.project.name;
  await gotoWithSingleWebKitInternalErrorRetry(page, "/login");
  await useSession(page, applicant);
  await gotoWithSingleWebKitInternalErrorRetry(page, "/零星采购工作台");
  await page.getByRole("button", { name: "新建采购申请", exact: true }).click();
  const createDialog = page.locator(".t-dialog").filter({ hasText: "新建零星材料采购申请" });
  await createDialog.getByPlaceholder("请选择项目").click();
  const projectName = `零采${testInfo.project.name}隔离项目`;
  const projectOption = page
    .locator(".t-select__dropdown:visible")
    .locator(".t-select-option")
    .filter({ hasText: new RegExp(` · ${projectName}$`, "u") });
  await expect(projectOption).toHaveCount(1);
  await projectOption.click();
  await expect(page.locator(".t-select__dropdown:visible")).toHaveCount(0);
  await createDialog.getByPlaceholder("如：工程部").fill("浏览器工程部");
  await createDialog.getByPlaceholder("如：杨帅").fill("浏览器申请人");
  const calendarDate = await page.evaluate(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() + 1 };
  });
  // Exercise a month change without assuming the month in which the test is run.
  const arrivalMonth = calendarDate.month === 12 ? 11 : calendarDate.month + 1;
  const arrivalDate = `${calendarDate.year}-${String(arrivalMonth).padStart(2, "0")}-03`;
  const arrivalDateInput = createDialog.getByPlaceholder("请选择日期");
  await arrivalDateInput.click();
  const datePanel = page.locator(".t-date-picker__panel:visible");
  await expect(datePanel).toBeVisible();
  const monthController = datePanel.locator(".t-date-picker__header-controller-month");
  await expect(monthController.getByRole("textbox")).toHaveValue(`${calendarDate.month} 月`);
  await monthController.click();
  const arrivalMonthOption = datePanel
    .locator(".t-date-picker__header-controller-month-popup:visible")
    .locator(".t-select-option")
    .filter({ hasText: new RegExp(`^${arrivalMonth} 月$`, "u") });
  await expect(arrivalMonthOption).toHaveCount(1);
  await arrivalMonthOption.click();
  await expect(monthController.getByRole("textbox")).toHaveValue(`${arrivalMonth} 月`);
  await datePanel
    .locator(".t-date-picker__cell:not(.t-date-picker__cell--additional)")
    .getByText("3", { exact: true })
    .click();
  await expect(arrivalDateInput).toHaveValue(arrivalDate);
  await createDialog.getByPlaceholder("说明现场为什么需要本次零星采购").fill(`浏览器旧版原因-${label}`);
  const grid = createDialog.getByTestId("spot-request-grid").locator("revo-grid");
  const created = page.waitForResponse((response) => response.url().endsWith("/spot-procurements") && response.request().method() === "POST");
  if (testInfo.project.name === "desktop") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: "http://127.0.0.1:4215"
    });
    await page.evaluate(async () => {
      await navigator.clipboard.writeText("砂子\t中砂\t吨\t2.50\t\t\t现场使用\n水泥\tP.O 42.5\t袋\t0.01\t\t\t补充用料");
    });
    await grid.locator('revogr-data[col-type="colPinStart"] [data-rgrow="0"][data-rgcol="1"]').click();
    await page.keyboard.press("ControlOrMeta+V");
    await expect(grid.getByRole("gridcell", { name: "水泥", exact: true })).toBeVisible();
  } else {
    await createDialog.getByRole("button", { name: "新增材料", exact: true }).click();
    async function enterCell(cell: Locator, row: number, prop: string, value: string) {
      await cell.dblclick();
      const overlay = grid.locator("revogr-edit");
      // Enter advances to the next row. WebKit can keep that overlay mounted
      // until RevoGrid applies the subsequent pointer selection.
      await expect.poll(() => overlay.evaluateAll(elements => {
        const target = (elements.length === 1 ? elements[0] : undefined) as (HTMLElement & {
          editCell?: { y: number; prop: string };
        }) | undefined;
        return target?.editCell ? [target.editCell.y, target.editCell.prop] : null;
      })).toEqual([row, prop]);
      const editor = overlay.locator("input");
      await expect(editor).toBeFocused();
      await expect(editor).toHaveValue("");
      await page.keyboard.insertText(value);
      await expect(editor).toHaveValue(value);
      await page.keyboard.press("Enter");
      await expect(cell).toHaveText(value);
    }
    for (const [index, material, unit, quantity] of [[0, "砂子", "吨", "2.50"], [1, "水泥", "袋", "0.01"]] as const) {
      // Optional fields first so autosave cannot interrupt an incomplete row.
      for (const [prop, column, value] of [["unit", 1, unit], ["quantity", 2, quantity]] as const) {
        await grid.evaluate((element, key) => {
          return (element as HTMLElement & { scrollToColumnProp(column: string): Promise<void> }).scrollToColumnProp(key);
        }, prop);
        const cell = grid.locator(`revogr-data[col-type="rgCol"] [data-rgrow="${index}"][data-rgcol="${column}"]`);
        await enterCell(cell, index, prop, value);
      }
      const materialCell = grid.locator(`revogr-data[col-type="colPinStart"] [data-rgrow="${index}"][data-rgcol="1"]`);
      await enterCell(materialCell, index, "materialName", material);
      await expect(grid.getByRole("gridcell", { name: material, exact: true })).toBeVisible();
    }
  }
  await createDialog.getByRole("button", { name: "保存草稿", exact: true }).click();
  const createdResponse = await created;
  expect(createdResponse.status(), await createdResponse.text()).toBe(201);
  const id = ((await createdResponse.json()) as { procurementId: string }).procurementId;
  await page.waitForURL((url) => decodeURIComponent(url.pathname) === `/零星采购/${id}`);
  async function readDraft() {
    const response = await request.get(`${process.env.POL115_API_URL}/spot-procurements/${id}`, {
      headers: { authorization: `Bearer ${applicant.tokens.accessToken}` }
    });
    expect(response.status()).toBe(200);
    return response.json();
  }
  const originalDraft = await readDraft();
  expect(originalDraft.currentVersion).toMatchObject({ requestProtocolVersion: 2, draftRevision: expect.any(Number) });
  expect(originalDraft.lines).toMatchObject([
    { materialName: "砂子", unit: "吨", quantity: "2.5" },
    { materialName: "水泥", unit: "袋", quantity: "0.01" }
  ]);
  const panelByHeading = (name: string) => page.locator("section.detail-panel").filter({
    has: page.getByRole("heading", { name, exact: true })
  });
  const processPanel = page.locator("section.detail-panel").filter({
    has: page.getByRole("heading", { name: "审批与动作", exact: true })
  });
  await page.locator(".t-tabs").getByText("材料与附件", { exact: true }).click();
  await expect(panelByHeading("材料明细").getByText("水泥", { exact: true })).toBeVisible();
  await page.locator(".t-tabs").getByText("审批与动作", { exact: true }).click();
  const initialSubmission = page.waitForResponse((response) => response.url().endsWith(`/spot-procurements/${id}/submission`) && response.request().method() === "POST");
  await processPanel.getByRole("button", { name: "提交采购审批", exact: true }).click();
  const submittedResponse = await initialSubmission;
  expect(submittedResponse.status()).toBe(201);
  expect(submittedResponse.request().postDataJSON()).toMatchObject({
    expectedVersionId: originalDraft.currentVersion.id, expectedDraftRevision: originalDraft.currentVersion.draftRevision
  });
  await expect(page.getByText("零星材料采购申请已提交审批。", { exact: true })).toBeVisible();

  await useSession(page, director);
  await page.locator(".t-tabs").getByText("审批与动作", { exact: true }).click();
  await processPanel.getByRole("button", { name: "退回申请人", exact: true }).click();
  const returnDialog = page.locator(".t-dialog").filter({ hasText: "退回采购申请人" });
  await returnDialog.locator("textarea").fill("请补充具体施工区域");
  const returned = page.waitForResponse((response) => response.url().endsWith(`/spot-procurements/${id}/approval`) && response.request().method() === "POST");
  await returnDialog.getByRole("button", { name: "确认退回", exact: true }).click();
  expect((await returned).status()).toBe(201);
  await expect(page.getByText("采购申请已退回，并已生成新的修改草稿。", { exact: true })).toBeVisible();
  await expect(returnDialog).toBeHidden();

  await useSession(page, applicant);
  await page.locator(".t-tabs").getByText("审批与动作", { exact: true }).click();
  await processPanel.getByRole("button", { name: "编辑采购草稿", exact: true }).click();
  const editDialog = page.locator(".t-dialog").filter({ hasText: "编辑零星材料采购草稿" });
  await editDialog.locator("label").filter({ hasText: "物资用途及采购原因" }).locator("textarea").fill(`浏览器新版原因-${label}`);
  const saved = page.waitForResponse((response) => response.url().endsWith(`/spot-procurements/${id}/draft`) && response.request().method() === "PATCH");
  await editDialog.getByRole("button", { name: "保存草稿", exact: true }).click();
  expect((await saved).status()).toBe(200);
  await expect(editDialog).toBeHidden();
  await page.locator(".t-tabs").getByText("采购申请", { exact: true }).click();
  const overviewPanel = panelByHeading("零星/小额材料采购申请表");
  await expect(overviewPanel.locator(".detail-grid").getByText(`浏览器新版原因-${label}`, { exact: true })).toBeVisible();
  const versionList = overviewPanel.locator(".version-list");
  const versionTwo = versionList.getByRole("row").filter({ hasText: "V2" });
  const versionOne = versionList.getByRole("row").filter({ hasText: "V1" });
  await expect(versionTwo.getByText(`浏览器新版原因-${label}`, { exact: true })).toBeVisible();
  await expect(versionOne.getByText(`浏览器旧版原因-${label}`, { exact: true })).toBeVisible();
  await page.locator(".t-tabs").getByText("审批与动作", { exact: true }).click();
  const revisedDraft = await readDraft();
  expect(revisedDraft.currentVersion.id).not.toBe(originalDraft.currentVersion.id);
  const resubmission = page.waitForResponse((response) => response.url().endsWith(`/spot-procurements/${id}/submission`) && response.request().method() === "POST");
  await processPanel.getByRole("button", { name: "提交采购审批", exact: true }).click();
  const resubmittedResponse = await resubmission;
  expect(resubmittedResponse.status()).toBe(201);
  const resubmitted = resubmittedResponse.request().postDataJSON() as { expectedVersionId: string; expectedDraftRevision: number };
  expect(resubmitted).toMatchObject({
    expectedVersionId: revisedDraft.currentVersion.id, expectedDraftRevision: revisedDraft.currentVersion.draftRevision
  });
  await expect(page.getByText("零星材料采购申请已提交审批。", { exact: true })).toBeVisible();

  for (const [session, nodeIndex] of [[director, 0], [manager, 1]] as const) {
    await useSession(page, session);
    await page.locator(".t-tabs").getByText("审批与动作", { exact: true }).click();
    await expect(page.locator(".business-detail-header__facts").getByText("并联审批", { exact: true })).toBeVisible();
    await processPanel.getByRole("button", { name: "审批通过", exact: true }).click();
    const dialog = page.locator(".t-dialog").filter({ hasText: "确认通过采购审批" });
    const approved = page.waitForResponse((response) => response.url().endsWith(`/spot-procurements/${id}/approval`) && response.request().method() === "POST");
    await dialog.getByRole("button", { name: "确认通过", exact: true }).click();
    const response = await approved;
    expect(response.status()).toBe(201);
    expect(response.request().postDataJSON()).toMatchObject({ expectedVersionId: resubmitted.expectedVersionId, expectedNodeIndex: nodeIndex });
    await expect(page.getByText("采购审批已通过。", { exact: true })).toBeVisible();
    await expect(dialog).toBeHidden();
  }

  await expect(page.locator(".business-detail-header").getByText("采购已批，办理中", { exact: true })).toBeVisible();
  const approvedDetail = await readDraft();
  expect(approvedDetail).toMatchObject({ purchaseTask: { pending: true, requiresReceipt: false }, payments: [], receipt: { available: false } });
  await page.locator(".t-tabs").getByText("采购申请", { exact: true }).click();
  await expect(overviewPanel.locator(".detail-grid").getByText(`浏览器新版原因-${label}`, { exact: true })).toBeVisible();
  await expect(page.locator("body")).not.toContainText(id);
  expect(await page.locator(".spot-procurement-detail").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test("付款详情登记退款并回读，桌面与390窄屏保持隔离", async ({ page, request }, testInfo) => {
  const finance = JSON.parse(process.env.POL115_SPOT_REFUND_SESSION!) as Session;
  const coordinates = (JSON.parse(process.env.POL115_SPOT_REFUND_COORDINATES!) as Record<string, { procurementId: string; paymentId: string }>)[testInfo.project.name]!;
  await gotoWithSingleWebKitInternalErrorRetry(page, "/login");
  await useSession(page, finance);
  // Navigation load can precede this real API response; keep the original UI assertion window.
  if (testInfo.project.name === "mobile") {
    let firstDetail = true;
    await page.route(`**/spot-procurement-payments/${coordinates.paymentId}`, async (route) => {
      if (firstDetail && route.request().method() === "GET") {
        firstDetail = false;
        await new Promise<void>((resolve) => setTimeout(resolve, 6_000));
      }
      await route.continue();
    });
  }
  await openRefundPayment(page, coordinates.paymentId);
  const form = page.locator(".payment-refund-form");
  await expect(form.getByText("待退款整笔差额", { exact: true })).toBeVisible();
  await expect(form.getByText("¥200.00", { exact: true })).toBeVisible();
  let releaseCapability!: () => void;
  const capabilityReleased = new Promise<void>((resolve) => { releaseCapability = resolve; });
  let delayCapability = true;
  let refundMutations = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && (request.url().includes("refund-voucher-file-uploads") || request.url().endsWith(`/spot-procurements/${coordinates.procurementId}/refunds`))) {
      refundMutations += 1;
    }
  });
  await page.route(`**/spot-procurement-payments/${coordinates.paymentId}`, async (route) => {
    if (delayCapability && route.request().method() === "GET") {
      delayCapability = false;
      await capabilityReleased;
    }
    await route.continue();
  });
  await form.locator('input[type="file"]').setInputFiles({ name: `${testInfo.project.name}-退款.png`, mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=", "base64") });
  await form.getByRole("button", { name: "确认登记退款", exact: true }).click();
  await page.getByRole("button", { name: "确定", exact: true }).click();
  await expect.poll(() => delayCapability, { timeout: 10_000, message: "退款提交未发起精确付款能力读取" }).toBe(false);
  const leavePayment = page.waitForURL((url) => decodeURIComponent(url.pathname) === "/零星材料付款工作台");
  await page.getByRole("button", { name: "返回工作台", exact: true }).click();
  await leavePayment;
  await expect(page.getByRole("heading", { name: "零星材料付款工作台", exact: true })).toBeVisible();
  const capabilityResponse = page.waitForResponse((response) =>
    response.request().method() === "GET" &&
    response.url().endsWith(`/spot-procurement-payments/${coordinates.paymentId}`)
  );
  releaseCapability();
  expect((await capabilityResponse).status()).toBe(200);
  await page.waitForLoadState("networkidle");
  await expect(page.locator(".payment-refund-receipt")).toHaveCount(0);
  await expect(page.getByText("退款到账事实和凭证已登记", { exact: true })).toHaveCount(0);
  expect(refundMutations).toBe(0);
  await page.unroute(`**/spot-procurement-payments/${coordinates.paymentId}`);
  await openRefundPayment(page, coordinates.paymentId);
  const retryForm = page.locator(".payment-refund-form");
  await expect(retryForm.getByText("待退款整笔差额", { exact: true })).toBeVisible();
  await retryForm.locator('input[type="file"]').setInputFiles({ name: `${testInfo.project.name}-退款.png`, mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=", "base64") });
  const refundResponse = page.waitForResponse((response) => response.url().endsWith(`/spot-procurements/${coordinates.procurementId}/refunds`) && response.request().method() === "POST");
  await retryForm.getByRole("button", { name: "确认登记退款", exact: true }).click();
  await page.getByRole("button", { name: "确定", exact: true }).click();
  expect((await refundResponse).status()).toBe(201);
  const receipt = page.locator(".payment-refund-receipt");
  await expect(receipt.getByText("¥200.00", { exact: true })).toBeVisible();
  await expect(receipt.getByText("已处理完成", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.locator(".payment-refund-receipt").getByText("¥200.00", { exact: true })).toBeVisible();
  await gotoWithSingleWebKitInternalErrorRetry(page, "/零星材料付款工作台");
  await openRefundPayment(page, coordinates.paymentId);
  await expect(page.locator(".payment-refund-receipt").getByText("¥200.00", { exact: true })).toBeVisible();
  const receiptRead = await request.get(`${process.env.POL115_API_URL}/spot-procurements/${coordinates.procurementId}/receipt`, { headers: { authorization: `Bearer ${finance.tokens.accessToken}` } });
  expect(receiptRead.status()).toBe(403);
  await expect(page.locator("body")).not.toContainText(coordinates.paymentId);
  expect(await page.locator(".spot-payment-detail").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});

// 由真实 PG 夹具在原业务链完成后单独执行手机独立启动样本。
// Playwright 为不同 repeatEachIndex 建立独立 worker/browser，覆盖浏览器首次启动。
test("零采入口独立浏览器启动保持会话并完成首页读取", async ({ page }) => {
  const applicant = JSON.parse(process.env.POL115_BROWSER_SESSION!) as Session;
  await gotoWithSingleWebKitInternalErrorRetry(page, "/login");
  await useSession(page, applicant);
  const [response] = await Promise.all([
    page.waitForResponse((result) => result.request().method() === "GET" && new URL(result.url()).pathname === "/api/spot-procurements"),
    gotoWithSingleWebKitInternalErrorRetry(page, "/零星采购工作台")
  ]);
  const status = response.status();
  expect(status, `POL115_SPOT_COLD_HTTP 200 ${status}`).toBe(200);
  await expect(page.getByRole("button", { name: "新建采购申请", exact: true })).toBeVisible();
});
