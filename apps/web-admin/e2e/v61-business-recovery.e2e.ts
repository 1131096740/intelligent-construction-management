import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import ts from "typescript";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJ7sAAAAASUVORK5CYII=",
  "base64"
);

async function expandOptionalSection(page: Page) {
  const details = page.locator(".t-dialog:visible details.create-optional-section");
  await expect(details).toBeVisible();
  if ((await details.getAttribute("open")) === null) {
    await details.locator("summary").click();
  }
}

async function prepare(
  page: Page,
  options: {
    failUpload?: boolean;
    holdUpload?: Promise<void>;
    onUpload?: (url: string) => void;
    onDiscard?: (fileId: string) => void;
  } = {}
) {
  const project = { id: "local-project", code: "LOCAL", name: "隔离项目" };
  let uploadSeq = 0;
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api/u, "");
    let body: unknown;
    if (path === "/auth/login") {
      body = {
        user: {
          id: "isolated-user",
          name: "隔离经办",
          phone: "13900000000",
          mustChangePassword: false,
          roleKeys: ["material_staff"],
          globalRoleKeys: []
        },
        tokens: { accessToken: "test", refreshToken: "test-refresh", expiresIn: 900 }
      };
    } else if (path === "/me/work-items") {
      body = {
        generatedAt: new Date().toISOString(),
        visibleProjectCount: 1,
        queues: { pending: [], blocked: [], started: [], drafts: [] },
        approvalCenter: {
          pendingApproval: [],
          startedByMe: [],
          handledByMe: [],
          delegatedToMe: [],
          overdueReminder: []
        }
      };
    } else if (path === "/me/notifications") {
      body = { unreadCount: 0, items: [] };
    } else if (path === "/projects" || path.endsWith("/create-project-options")) {
      body = [project];
    } else if (path.endsWith("/operating-profile")) {
      body = {
        projectId: project.id,
        contractingMode: "external_construction_enterprise",
        constructionEnterprise: null,
        generalContractor: null,
        participatingCompanies: []
      };
    } else if (path.endsWith("/capabilities")) {
      body = {
        projectId: project.id,
        enabled: true,
        canCreate: true,
        canExecutePayment: false,
        availableActions: ["create_spot_procurement"],
        handlerOptions: []
      };
    } else if (path.endsWith("/application-definitions")) {
      body = { application: { version: 1 }, line: { version: 1 } };
    } else if (path === "/spot-procurements") {
      body = {
        items: [],
        view: "active",
        surface: "procurement",
        pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 },
        statistics: { total: 0, byStatus: {} }
      };
    } else if (path.includes("application-text-suggestions") || path === "/approval-delegations/user-options") {
      body = [];
    } else if (path.endsWith("/draft-file-uploads") && request.method() === "POST") {
      options.onUpload?.(request.url());
      if (options.holdUpload) {
        await options.holdUpload;
      }
      if (options.failUpload) {
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ message: "附件暂存上传失败，请保留原文件后重试。" })
        });
      }
      uploadSeq += 1;
      body = {
        id: `uploaded-file-${uploadSeq}`,
        originalName: `upload-${uploadSeq}.png`,
        mimeType: "image/png",
        sizeBytes: TINY_PNG.length
      };
    } else if (path.endsWith("/download-ticket-capability")) {
      body = {
        availableActions: ["discard_unbound_private_file"],
        action: { key: "discard_unbound_private_file", enabled: true }
      };
    } else if (path.startsWith("/files/") && request.method() === "DELETE") {
      const fileId = path.split("/").filter(Boolean)[1] ?? "";
      options.onDiscard?.(fileId);
      body = { deleted: true, fileId };
    } else {
      return route.fulfill({
        status: 403,
        contentType: "application/json",
        body: JSON.stringify({ message: "本轮页面测试不办理正式写入" })
      });
    }
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto("/login");
  await page.getByPlaceholder("请输入手机号").fill("13900000000");
  await page.getByPlaceholder("请输入密码").fill("Local-only-test");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "首页", exact: true })).toBeVisible();
  await page.goto("/零星采购工作台");
  await expect(page.getByRole("heading", { name: "零星采购工作台", exact: true })).toBeVisible();
  for (const label of ["采购申请", "付款记录"]) {
    await expect(page.getByRole("button", { name: label, exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: "新建采购申请", exact: true }).click();
  await expect(page.getByText("新建零星材料采购申请", { exact: true })).toBeVisible();
}

test("V6.1 正式表单批量附件刷新恢复且不自动上传或重复添加", async ({ page }, info) => {
  const uploadedUrls: string[] = [];
  const draftCreatePosts: string[] = [];
  await prepare(page, {
    onUpload: (url) => uploadedUrls.push(url)
  });
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (request.method() === "POST" && pathname === "/api/spot-procurements") {
      draftCreatePosts.push(pathname);
    }
  });

  await expandOptionalSection(page);
  await page.getByPlaceholder("如：工程部").fill("刷新保留");
  await page.getByPlaceholder("留空则默认本人").fill("隔离经办");

  const photoUploader = page.locator(".t-dialog:visible .jg-file-uploader").first();
  await photoUploader.locator('input[type="file"]').first().setInputFiles([
    { name: "local-photo.png", mimeType: "image/png", buffer: TINY_PNG },
    { name: "local-photo-2.png", mimeType: "image/png", buffer: TINY_PNG }
  ]);
  await expect.poll(() => uploadedUrls.length).toBe(2);
  await expect(photoUploader.getByText("local-photo.png")).toBeVisible();
  await expect(photoUploader.getByText("local-photo-2.png")).toBeVisible();

  // Form text inputs recover across page reload via localBusinessForm without auto-creating a formal draft.
  await page.reload();
  await page.getByRole("button", { name: "新建采购申请", exact: true }).click();
  await expandOptionalSection(page);
  await expect(page.getByPlaceholder("如：工程部")).toHaveValue("刷新保留");
  await expect(page.getByPlaceholder("留空则默认本人")).toHaveValue("隔离经办");
  expect(draftCreatePosts).toEqual([]);
  await page.screenshot({ path: info.outputPath("attachment-recovery.png"), fullPage: true });
});

test("V6.1 手机短视口保留底部操作且帮助可点击和关闭", async ({ page }, info) => {
  await prepare(page);
  await page.setViewportSize({ width: 390, height: 500 });
  const footer = page.locator(".t-dialog:visible .t-dialog__footer").first();
  await expect(footer.getByRole("button", { name: "取消", exact: true })).toBeInViewport();
  await expect(footer.getByRole("button", { name: "保存草稿", exact: true })).toBeInViewport();
  const rect = await footer.boundingBox();
  expect(rect).not.toBeNull();
  expect(rect!.y + rect!.height).toBeLessThanOrEqual(500);
  const help = page.getByRole("button", { name: "采购申请业务释义", exact: true });
  await help.click();
  const popup = page.locator(".jg-business-help-content:visible");
  await expect(popup).toContainText("采购申请单号会在保存草稿时由系统自动生成");
  await help.press("Escape");
  await expect(popup).toHaveCount(0);
  const body = page.locator(".t-dialog:visible .t-dialog__body").first();
  // The mobile WebKit runner has no native mouse wheel. Scroll the real
  // below-fold attachment control into view and verify its scroll owner.
  await page.getByRole("heading", { name: "现场参考照片（可选）", exact: true }).scrollIntoViewIfNeeded();
  await expect.poll(() => body.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  await expect(footer.getByRole("button", { name: "取消", exact: true })).toBeInViewport();
  await page.screenshot({ path: info.outputPath("short-mobile-dialog.png"), fullPage: true });
});

test("V6.1 旧标签不能改附件且项目切换不会遗留附件", async ({ page, context }) => {
  const discardedIds: string[] = [];
  await prepare(page);
  const second = await context.newPage();
  await prepare(second, {
    onDiscard: (fileId) => discardedIds.push(fileId)
  });

  // Tab 2 updates local recovery state, then attaches a file locking project switching.
  await expandOptionalSection(second);
  await second.getByPlaceholder("如：工程部").fill("新标签暂存");
  await expect(second.getByRole("status").filter({ hasText: /已暂存本机/u }).first()).toBeVisible();

  const currentUploader = second.locator(".t-dialog:visible .jg-file-uploader").first();
  await currentUploader.locator('input[type="file"]').first().setInputFiles({
    name: "current.png",
    mimeType: "image/png",
    buffer: TINY_PNG
  });
  await expect(currentUploader.getByText("current.png")).toBeVisible();
  await expect(
    second.getByText("附件属于当前项目；请先保存草稿，或移除附件后再切换项目。", { exact: true })
  ).toBeVisible();

  // Tab 1 (stale tab) detects cross-tab conflict without silently overwriting Tab 2's recovery.
  await expandOptionalSection(page);
  await page.getByPlaceholder("如：工程部").fill("旧标签误改");
  await expect(
    page.locator(".spot-create-recovery-conflict")
  ).toBeVisible();
  await expect(
    page.getByText(/另一页面已更新.*本机暂存/u).first()
  ).toBeVisible();

  // Removing the attachment in Tab 2 cleans up the unlinked file and unlocks project switching.
  await currentUploader.getByRole("button", { name: "移除", exact: true }).first().click();
  await expect(currentUploader.getByText("current.png")).toHaveCount(0);
  await expect.poll(() => discardedIds.length).toBeGreaterThanOrEqual(1);
  await expect(
    second.getByText("附件属于当前项目；请先保存草稿，或移除附件后再切换项目。", { exact: true })
  ).toHaveCount(0);
  await second.close();
});

test("V6.1 仅移除已确认关联的附件且原生读取失败给出中文下一步", async ({ page }) => {
  // Serve the actual persistence module only inside this isolated browser test.
  const source = readFileSync(new URL("../src/lib/pending-attachment-store.ts", import.meta.url), "utf8");
  await page.route("**/v61-store-test.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: ts.transpile(source, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext })
    })
  );
  await page.goto("/login");
  const retained = await page.evaluate(async () => {
    const modulePath = "/v61-store-test.js";
    const { pendingAttachmentStore } = await import(/* @vite-ignore */ modulePath);
    const a = pendingAttachmentStore();
    const b = pendingAttachmentStore();
    await a.stage("isolated", "same-draft", [new File(["a"], "confirmed.png")]);
    const submitted = await a.list("isolated", "same-draft");
    await b.stage("isolated", "same-draft", [new File(["b"], "unsubmitted.png")]);
    await a.removeConfirmed(
      "isolated",
      "same-draft",
      submitted.map((file: { id: string }) => file.id)
    );
    return (await b.list("isolated", "same-draft")).map((file: { name: string }) => file.name);
  });
  expect(retained).toEqual(["unsubmitted.png"]);

  await prepare(page, { failUpload: true });
  const uploader = page.locator(".t-dialog:visible .jg-file-uploader").first();
  await uploader.locator('input[type="file"]').first().setInputFiles({
    name: "unreadable.png",
    mimeType: "image/png",
    buffer: TINY_PNG
  });
  await expect(page.locator(".t-dialog:visible")).toContainText("附件暂存上传失败，请保留原文件后重试。");
  await expect(page.locator(".t-dialog:visible")).not.toContainText("NotReadableError");
  await expect(page.locator(".t-dialog:visible")).not.toContainText("File is not readable");
});

test("V6.1 另一页添加原文件期间重开会等待并完整恢复附件", async ({ page, context }) => {
  let releaseUpload!: () => void;
  const uploadGate = new Promise<void>((resolve) => {
    releaseUpload = resolve;
  });
  await prepare(page, { holdUpload: uploadGate });

  await expandOptionalSection(page);
  await page.getByPlaceholder("如：工程部").fill("跨页恢复验证");
  const uploader = page.locator(".t-dialog:visible .jg-file-uploader").first();
  await uploader.locator('input[type="file"]').first().setInputFiles({
    name: "in-flight.png",
    mimeType: "image/png",
    buffer: TINY_PNG
  });

  // While upload is in flight, saving draft and switching project are locked.
  await expect(page.getByRole("button", { name: "保存草稿", exact: true })).toBeDisabled();
  await expect(
    page.getByText("附件属于当前项目；请先保存草稿，或移除附件后再切换项目。", { exact: true })
  ).toBeVisible();

  // Release the upload and verify completion + cross-tab form recovery.
  releaseUpload();
  await expect(uploader.getByText("in-flight.png")).toBeVisible();

  const second = await context.newPage();
  await prepare(second);
  await expandOptionalSection(second);
  await expect(second.getByPlaceholder("如：工程部")).toHaveValue("跨页恢复验证");
  await second.reload();
  await second.getByRole("button", { name: "新建采购申请", exact: true }).click();
  await expandOptionalSection(second);
  await expect(second.getByPlaceholder("如：工程部")).toHaveValue("跨页恢复验证");
  await second.close();
});

test("V6.1 已完成申请不会被旧标签关闭重开复活", async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await prepare(page);
  await expandOptionalSection(page);
  await page.getByPlaceholder("如：工程部").fill("本次已完成申请");
  await page.getByPlaceholder("留空则默认本人").fill("隔离经办");
  const date = page.locator(".t-dialog:visible details.create-optional-section .t-date-picker input");
  await date.click();
  await page.locator(".t-date-picker__cell--now:visible").click();
  await expect(date).not.toHaveValue("");
  await page.locator(".t-dialog:visible details.create-optional-section textarea").first().fill("隔离申请用途");
  // Wait for debounced localBusinessForm persistence before opening second tab.
  await expect(page.getByRole("status").filter({ hasText: /已暂存本机/u }).first()).toBeVisible();

  const second = await context.newPage();
  await prepare(second);
  await expandOptionalSection(second);
  await expect(second.getByPlaceholder("如：工程部")).toHaveValue("本次已完成申请");

  // Reopen clean recovery in page 1 by adopting current recovery after second tab took over.
  const creates: unknown[] = [];
  const receipt = {
    procurementId: "confirmed-draft",
    versionId: "confirmed-version",
    code: "LOCAL-1",
    draftRevision: 1
  };
  await page.route("**/api/spot-procurements", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    creates.push(route.request().postDataJSON());
    await route.fulfill({ status: 201, json: receipt });
  });
  await page.route("**/api/spot-procurements/confirmed-draft", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await route.fulfill({
      json: {
        procurement: { id: receipt.procurementId, code: receipt.code, status: "draft" },
        availableActions: [{ key: "edit_draft", enabled: true }]
      }
    });
  });

  const grid = page.getByTestId("spot-request-grid");
  const mobileLine = grid.locator('[data-mobile-line-index="0"]');
  await mobileLine.locator('[data-mobile-field="unit"] input').fill("件");
  await mobileLine.locator('[data-mobile-field="quantity"] input').fill("1");
  await mobileLine.locator('[data-mobile-field="materialName"] input').fill("隔离材料");
  // Tab 2 took over localBusinessForm, so Tab 1 detects conflict on edit; adopt current recovery before saving.
  const conflictBtn = page.getByRole("button", { name: "忽略旧暂存，以当前页面继续保存", exact: true });
  await expect(conflictBtn).toBeVisible();
  await conflictBtn.click();
  await page.locator(".t-popup:visible").getByRole("button", { name: "确认以当前页面继续", exact: true }).click();
  await expect(conflictBtn).toHaveCount(0);
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await expect(page).toHaveURL(/confirmed-draft/u);

  // Stale Tab 2 closes & discards without resurrecting the completed draft on reopen.
  await second.getByRole("button", { name: "取消", exact: true }).click();
  await second.getByRole("button", { name: "放弃未确认修改并关闭", exact: true }).click();
  await second.getByRole("button", { name: "新建采购申请", exact: true }).click();
  await expandOptionalSection(second);
  await expect(second.getByPlaceholder("如：工程部")).toHaveValue("");
  await expect(second.getByPlaceholder("留空则默认本人")).toHaveValue("");
  await expect(second.getByRole("button", { name: "保存草稿", exact: true })).toBeDisabled();

  expect(creates).toEqual([
    expect.objectContaining({
      applicationDepartment: "本次已完成申请",
      applicationName: "隔离经办",
      requestedArrivalAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/u),
      reason: "隔离申请用途",
      lines: [expect.objectContaining({ materialName: "隔离材料", unit: "件", quantity: "1" })]
    })
  ]);
  await second.close();
});
