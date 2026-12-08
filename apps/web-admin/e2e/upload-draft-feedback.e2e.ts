import { expect, test, type Page } from "@playwright/test";

async function harness(page: Page, kind: string) {
  await page.route("**/__local-upload-draft-test?*", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="app"></div><script type="module" src="/e2e/fixtures/upload-draft-harness.ts"></script></body></html>' }));
  await page.goto(`/__local-upload-draft-test?kind=${kind}`);
}
const file = { name: "历史资料.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 local synthetic fixture") };
for (const width of [1280, 390]) {
  test(`经营接管 ${width} 多文件部分失败保留并复用已上传文件`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    let uploads = 0; let associations = 0;
    const batch = { id: "batch-1", batchNo: "本地合成批次", sourceFileId: null, status: "draft", revision: 1, totalRows: 1, readyRows: 1, blockedRows: 0, warningRows: 0, sceneKeys: [], createdAt: null, rows: [], confirmations: [], activation: null };
    await page.route("**/api/**", async route => {
      const path = new URL(route.request().url()).pathname;
      if (!path.startsWith("/api/")) return route.continue();
      if (path.endsWith("/projects")) return route.fulfill({ json: [{ id: "project-1", code: "TEST", name: "隔离测试项目" }] });
      if (path.endsWith("/capability")) return route.fulfill({ json: { projectId: "project-1", scenes: [], actions: {}, confirmationProfessions: {}, availableActions: ["file_upload"] } });
      if (path.endsWith("/manifests")) return route.fulfill({ json: [] });
      if (path.endsWith("/files")) {
        uploads++;
        if (uploads === 2) return route.fulfill({ status: 503, json: { message: "文件服务暂不可用，请稍后重试" } });
        return route.fulfill({ json: { id: `file-${uploads}` } });
      }
      if (path.endsWith("/attachments")) { associations++; return route.fulfill({ json: { id: "group-1" } }); }
      return route.fulfill({ json: path.endsWith("/batch-1") ? batch : [batch] });
    });
    await harness(page, "operating");
    await page.getByRole("article").or(page.getByRole("row"))
      .filter({ has: page.getByText(batch.batchNo, { exact: true }) })
      .getByRole("button", { name: "查看批次", exact: true }).click();
    const panel = page.locator(".attachment-panel");
    await panel.getByPlaceholder("附件用途，例如：付款凭据、对账单").fill("现场原始资料");
    await panel.locator('input[type="file"]').setInputFiles([file, { ...file, name: "历史资料二.pdf" }]);
    await panel.getByRole("button", { name: "关联到批次", exact: true }).click();
    const error = panel.locator('[role="alert"]');
    await expect(error).toContainText("已保留所选文件");
    await expect(panel.getByText("历史资料二.pdf", { exact: true })).toBeVisible();
    await panel.getByRole("button", { name: "重试上传", exact: true }).click();
    await expect(panel.getByText("附件已关联到接管批次", { exact: true })).toBeVisible();
    expect(uploads).toBe(3); expect(associations).toBe(1);
  });
  test(`经营接管草稿 ${width} 删除失败保留并可重试`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    let deletes = 0;
    const batch = { id: "batch-1", batchNo: "待删除合成批次", status: "under_review", canDeleteDraft: true, revision: 1, totalRows: 0, readyRows: 0, blockedRows: 0, warningRows: 0, sceneKeys: [], rows: [], confirmations: [], activation: null };
    await page.route("**/api/**", async route => {
      const path = new URL(route.request().url()).pathname;
      if (!path.startsWith("/api/")) return route.continue();
      if (path.endsWith("/projects")) return route.fulfill({ json: [{ id: "project-1", code: "TEST", name: "隔离测试项目" }] });
      if (path.endsWith("/capability")) return route.fulfill({ json: { projectId: "project-1", scenes: [], actions: {}, confirmationProfessions: {}, availableActions: ["file_upload"] } });
      if (path.endsWith("/manifests")) return route.fulfill({ json: [] });
      if (path.endsWith("/draft-deletion")) {
        deletes++;
        return deletes === 1 ? route.fulfill({ status: 409, json: { message: "草稿已变化，请刷新后重试" } }) : route.fulfill({ json: { id: batch.id, deleted: true } });
      }
      return route.fulfill({ json: path.endsWith("/batch-1") ? batch : [batch] });
    });
    await harness(page, "operating");
    await page.getByRole("article").or(page.getByRole("row"))
      .filter({ has: page.getByText(batch.batchNo, { exact: true }) })
      .getByRole("button", { name: "查看批次", exact: true }).click();
    await page.getByRole("button", { name: "删除批次草稿", exact: true }).click();
    await page.getByRole("button", { name: "确认删除", exact: true }).click();
    await expect(page.locator('[role="alert"]').filter({ hasText: "草稿已变化" })).toBeVisible();
    await expect(page.getByRole("button", { name: "确认删除", exact: true })).toBeHidden();
    await page.getByRole("button", { name: "删除批次草稿", exact: true }).click();
    await page.getByRole("button", { name: "确认删除", exact: true }).click();
    await expect(page.getByRole("button", { name: "删除批次草稿", exact: true })).toBeHidden();
    await expect(page.getByText(batch.batchNo, { exact: true })).toBeHidden();
    expect(deletes).toBe(2);
  });
  for (const kind of ["expense", "procurement"]) {
    test(`草稿删除 ${width} ${kind} 确认与失败保留`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      let deletes = 0;
      await page.route("**/api/**", async route => {
        const path = new URL(route.request().url()).pathname;
      if (!path.startsWith("/api/")) return route.continue();
        if (path.endsWith("/draft-deletion")) {
          deletes++;
          if (deletes === 1) return route.fulfill({ status: 409, json: { message: "草稿已变化，请刷新后重试" } });
          return route.fulfill({ json: { id: kind === "expense" ? "claim-1" : "procurement-1", deleted: true } });
        }
        if (path.endsWith("/capability")) return route.fulfill({ json: { claimId: "claim-1", availableActions: ["delete_expense_claim_draft"], removableAttachmentIds: [] } });
        return route.fulfill({ json: kind === "expense" ? {
          id: "claim-1", code: "TEST-01", claimType: "incidental_expense", status: "draft", canDeleteDraft: true, project: { id: "project-1", name: "隔离测试项目" },
          requestedAmountCents: "100", loanOffsetAmountCents: "0", companyPayableAmountCents: "0", fundedAmountCents: "0", updatedAt: "2026-10-19T00:00:00.000Z", entrySnapshots: [], lines: [], attachments: [], paymentExecutions: [], loanDisbursements: [], loanRepayments: [], paymentSubjectCompanyEntities: [], paymentSubjectPermissions: { canAdjust: false }, handledByName: "合成员工", applicantName: "合成员工", fundsPermissions: {}, reason: "合成草稿"
        } : {
          id: "procurement-1", code: "TEST-02", status: "draft", statusLabel: "草稿", canDeleteDraft: true, revision: 1, requestedAmountCents: "100", approvals: [], submissions: [], payments: [], paymentSummary: { availableAmountCents: "100", reservedAmountCents: "0" }, reason: "合成采购"
        } });
      });
      await harness(page, kind);
      await page.getByRole("button", { name: "删除草稿", exact: true }).click();
      await expect(page.getByRole("button", { name: "确认删除", exact: true })).toBeVisible();
      expect(deletes).toBe(0);
      await page.getByRole("button", { name: "保留草稿", exact: true }).click();
      await expect(page.getByRole("button", { name: "确认删除", exact: true })).toBeHidden();
      expect(deletes).toBe(0);
      await page.getByRole("button", { name: "删除草稿", exact: true }).click();
      await page.getByRole("button", { name: "确认删除", exact: true }).click();
      await expect(page.getByText(/草稿已变化/).first()).toBeVisible();
      await expect(page.getByRole("button", { name: "确认删除", exact: true })).toBeHidden();
      await page.getByRole("button", { name: "删除草稿", exact: true }).click();
      await page.getByRole("button", { name: "确认删除", exact: true }).click();
      await expect(page.getByText(kind === "expense" ? "已返回费用列表" : "已返回采购列表")).toBeVisible();
      expect(deletes).toBe(2);
    });
  }
}
