import { expect, test } from "@playwright/test";

test("桌面生成同源二维码并在手机端完成后刷新状态", async ({ page }) => {
  let statusReads = 0;
  await page.route("**/api/**", (route) => route.fulfill({ contentType: "application/json", body: "[]" }));
  await page.route((url) => url.pathname === "/api/me/work-items", (route) => route.fulfill({
    json: {
      generatedAt: new Date().toISOString(),
      visibleProjectCount: 1,
      queues: { pending: [], blocked: [], started: [], drafts: [] },
      approvalCenter: { pendingApproval: [], startedByMe: [], handledByMe: [], delegatedToMe: [], overdueReminder: [] }
    }
  }));
  await page.route((url) => url.pathname === "/api/me/notifications", (route) => route.fulfill({
    json: { unreadCount: 0, items: [] }
  }));
  await page.route("**/api/auth/login", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      user: { id: "contract-staff-1", name: "测试合同员", phone: "13800000001", mustChangePassword: false, roleKeys: ["contract_staff"], globalRoleKeys: ["contract_staff"] },
      tokens: { accessToken: "access-token", refreshToken: "refresh-token", expiresIn: 900 }
    })
  }));
  await page.route("**/api/me/signature/ticket", (route) => route.fulfill({ contentType: "application/json", body: "null" }));
  await page.route("**/api/me/signature/canvas-capabilities", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      availableActions: ["upload_canvas_signature", "create_canvas_signature_handoff"]
    })
  }));
  await page.route("**/api/me/signature/canvas-handoffs", (route) => route.fulfill({
    contentType: "application/json", body: JSON.stringify({ token: "opaque-token", expiresAt: "2099-07-23T09:05:00.000Z" })
  }));
  await page.route("**/api/me/signature/canvas-handoffs/opaque-token", (route) => {
    statusReads += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        expiresAt: "2099-07-23T09:05:00.000Z",
        completedAt: statusReads >= 1 ? "2026-08-03T09:01:00.000Z" : null,
        signatureVersionId: statusReads >= 1 ? "version-1" : null,
        availableActions: []
      })
    });
  });

  await page.goto("/login");
  await page.getByPlaceholder("请输入手机号").fill("13800000001");
  await page.getByPlaceholder("请输入密码").fill("Jgzg@2026");
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page).not.toHaveURL(/\/login(?:\?|$)/);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/系统配置");

  await page.getByText("使用其他手机扫码签名", { exact: true }).click();
  await page.getByRole("button", { name: "生成手写签名二维码" }).click();
  await expect(page.getByAltText("手机手写签名二维码")).toBeVisible();
  await expect(page.getByText("手机端已完成手写签名，现在起可用于之后的审批。", { exact: true })).toBeVisible();
});

test("资料库只在服务端授权后生成下载票据", async ({ page }) => {
  let downloadTicketRequests = 0;
  let downloadCapabilityReads = 0;
  await page.addInitScript(() => {
    window.open = () => null;
  });
  await page.route("**/api/**", (route) => route.fulfill({ contentType: "application/json", body: "[]" }));
  await page.route((url) => url.pathname === "/api/me/work-items", (route) => route.fulfill({
    json: {
      generatedAt: new Date().toISOString(),
      visibleProjectCount: 1,
      queues: { pending: [], blocked: [], started: [], drafts: [] },
      approvalCenter: { pendingApproval: [], startedByMe: [], handledByMe: [], delegatedToMe: [], overdueReminder: [] }
    }
  }));
  await page.route((url) => url.pathname === "/api/me/notifications", (route) => route.fulfill({
    json: { unreadCount: 0, items: [] }
  }));
  await page.route("**/api/auth/login", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      user: { id: "contract-staff-1", name: "测试合同员", phone: "13800000001", mustChangePassword: false, roleKeys: ["contract_staff"], globalRoleKeys: ["contract_staff"] },
      tokens: { accessToken: "access-token", refreshToken: "refresh-token", expiresIn: 900 }
    })
  }));
  await page.route("**/api/archives", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      rows: [{
        id: "archive-1",
        documentNo: "GD-001",
        fileId: "archive-file-1",
        documentType: "合同归档件",
        businessRef: "HT-2026-001",
        project: "示范项目",
        fileSource: "双方最终签署版",
        fileSizeBytes: 1024,
        canDownload: true,
        disabledReason: null,
        archiveStatus: "已确认",
        statusTone: "success",
        uploadDepartment: "合同部",
        confirmedBy: "合同主管",
        lastAction: "刚刚"
      }],
      summary: { total: 1, contractArchives: 1, settlementArchives: 0, paymentFiles: 0, pending: 0 }
    })
  }));
  await page.route("**/api/files/archive-file-1/download-ticket-capability", (route) => {
    downloadCapabilityReads += 1;
    if (downloadCapabilityReads === 1) {
      return route.fulfill({
        status: 403,
        contentType: "application/json",
        body: JSON.stringify({ message: "当前账号无权下载该资料文件" })
      });
    }
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ availableActions: ["create_private_file_download_ticket"], action: { key: "create_private_file_download_ticket", enabled: true } })
    });
  });
  await page.route("**/api/files/archive-file-1/download-ticket", async (route) => {
    downloadTicketRequests += 1;
    expect(route.request().postDataJSON()).toEqual({ accessMode: "download" });
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ downloadUrl: "/files/download-tickets/ticket-1", expiresAt: "2099-07-23T09:05:00.000Z" })
    });
  });

  await page.goto("/login");
  await page.getByPlaceholder("请输入手机号").fill("13800000001");
  await page.getByPlaceholder("请输入密码").fill("Jgzg@2026");
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page).not.toHaveURL(/\/login(?:\?|$)/);
  await page.goto("/资料库");

  await page.getByText("下载", { exact: true }).click();
  await expect(page.getByText("当前账号无权下载该资料文件", { exact: true })).toBeVisible();
  expect(downloadTicketRequests).toBe(0);
  await page.getByText("下载", { exact: true }).click();
  await expect.poll(() => downloadTicketRequests).toBe(1);
  await expect(page.getByText("已申请资料下载，实际下载可在审计日志查看。", { exact: true })).toBeVisible();
});
