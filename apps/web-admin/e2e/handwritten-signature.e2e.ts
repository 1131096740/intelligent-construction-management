import { expect, test } from "@playwright/test";

test("本人可在设置页直接手写并提交透明 PNG 签名", async ({ page }) => {
  let saved = 0;
  await page.route("**/api/**", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify([])
  }));
  await page.route((url) => url.pathname === "/api/me/work-items", (route) => route.fulfill({
    json: {
      generatedAt: new Date().toISOString(),
      visibleProjectCount: 0,
      queues: { pending: [], blocked: [], started: [], drafts: [] },
      approvalCenter: { pendingApproval: [], startedByMe: [], handledByMe: [], delegatedToMe: [], overdueReminder: [] }
    }
  }));
  await page.route((url) => url.pathname === "/api/me/notifications", (route) => route.fulfill({
    json: { unreadCount: 0, items: [] }
  }));
  await page.route("**/api/auth/sessions", (route) => route.fulfill({
    json: { sessions: [], availableActions: [] }
  }));
  await page.route("**/api/approval-rule-assignments*", (route) => route.fulfill({
    json: { projectId: null, projects: [], roles: [] }
  }));
  await page.route("**/api/account-security/options", (route) => route.fulfill({
    json: { smsAvailable: false, hasRecoveryCode: false }
  }));
  await page.route("**/api/auth/login", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      user: {
        id: "employee-1",
        name: "测试员工",
        phone: "13800000001",
        mustChangePassword: false,
        roleKeys: ["employee"],
        globalRoleKeys: ["employee"]
      },
      tokens: { accessToken: "access-token", refreshToken: "refresh-token", expiresIn: 900 }
    })
  }));
  await page.route("**/api/me/signature/ticket", (route) => route.fulfill({
    contentType: "application/json",
    body: "null"
  }));
  await page.route("**/api/me/signature/canvas-capabilities", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      availableActions: ["upload_canvas_signature", "create_canvas_signature_handoff"]
    })
  }));
  await page.route("**/api/me/signature/canvas", async (route) => {
    saved += 1;
    expect(await route.request().headerValue("content-type")).toContain("multipart/form-data");
    expect(route.request().postDataBuffer()).toBeTruthy();
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ signatureFileId: "canvas-file-1", signatureVersionId: "canvas-version-1" })
    });
  });

  await page.goto("/login");
  await page.getByPlaceholder("请输入手机号").fill("13800000001");
  await page.getByPlaceholder("请输入密码").fill("Jgzg@2026");
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page).not.toHaveURL(/\/login(?:\?|$)/);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/系统配置");
  const signatureTab = page.getByRole("tab", { name: "个人签名", exact: true });
  await expect(signatureTab).toBeVisible();
  await signatureTab.click();
  await page.getByRole("button", { name: "全屏手写签名", exact: true }).click();
  await page.getByRole("button", { name: "开始签名", exact: true }).click();

  const pad = page.getByLabel("横向手写签字板");
  await expect(pad).toBeVisible();
  await pad.click({ trial: true });
  const box = await pad.boundingBox();
  expect(box).not.toBeNull();
  await pad.dispatchEvent("pointerdown", { pointerId: 1, isPrimary: true, clientX: box!.x + box!.width * 0.7, clientY: box!.y + box!.height * 0.2 });
  await pad.dispatchEvent("pointermove", { pointerId: 1, clientX: box!.x + box!.width * 0.3, clientY: box!.y + box!.height * 0.5 });
  await pad.dispatchEvent("pointermove", { pointerId: 1, clientX: box!.x + box!.width * 0.6, clientY: box!.y + box!.height * 0.8 });
  await pad.dispatchEvent("pointerup", { pointerId: 1 });
  await page.getByRole("button", { name: "预览签名" }).click();
  await expect(page.getByAltText("待保存手写签名")).toBeVisible();
  await expect(page.getByRole("button", { name: "保存手写签名" })).toBeEnabled();
  await page.getByRole("button", { name: "保存手写签名" }).click();
  await expect.poll(() => saved).toBe(1);
  await expect(page.locator("#main-content").getByText("手写签名已保存，将用于之后的审批。", { exact: true })).toBeVisible();
});
