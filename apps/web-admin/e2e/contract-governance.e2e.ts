import type { ContractV2LifecycleReadModel } from "@jiangkong/shared-domain";
import { expect, test, type Page } from "@playwright/test";
import {
  expectNoDocumentHorizontalOverflow,
  expectNoNestedHorizontalScrollers
} from "./helpers/responsive-assertions";

const versionId = "version-governed-1";
const documentCoordinates = { documentContentRevision: 4, documentContentFingerprint: "d".repeat(64) };
const governedViewports = [
  { width: 1512, height: 982 },
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
  { width: 1180, height: 820 },
  { width: 1024, height: 768 },
  { width: 900, height: 768 }
] as const;

test("受治理合同仅按后端动作展示签署归档，并以敏感确认提交最终版", async ({ page }) => {
  let detail = governedDetail();
  await installLoginRoutes(page, ["contract_staff"]);
  await page.route(`**/api/contracts/${versionId}/change-eligibility`, (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ eligible: false, reason: "当前版本尚未生效", currentEffective: null, activeChange: null })
  }));
  await page.route("**/api/approval-delegations/user-options", (route) => route.fulfill({
    contentType: "application/json",
    body: "[]"
  }));
  await page.route("**/api/contracts/HT-GOVERNED-001", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify(detail)
  }));

  let uploadedFinalBody: Record<string, unknown> | null = null;
  let privateFinalUploadRequests = 0;
  let finalAssociationAttempts = 0;
  let approvalOriginalDownloadBody: Record<string, unknown> | null = null;
  await page.route("**/api/files", (route) => {
    privateFinalUploadRequests += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ id: "private-final-file", originalName: "双方最终版.pdf" })
    });
  });
  await page.route("**/api/files/approval-file-1/download-ticket-capability", (route) => route.fulfill({
    json: {
      availableActions: ["create_private_file_download_ticket"],
      action: { key: "create_private_file_download_ticket", enabled: true }
    }
  }));
  await page.route("**/api/files/approval-file-1/download?ticket=short-lived", (route) => route.fulfill({
    contentType: "application/pdf",
    body: "%PDF-1.7 governed-approval-original"
  }));
  await page.route("**/api/files/approval-file-1/download-ticket", (route) => {
    approvalOriginalDownloadBody = route.request().postDataJSON() as Record<string, unknown>;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ downloadUrl: "/files/approval-file-1/download?ticket=short-lived", fileName: "审批前乙方签章版.pdf" })
    });
  });
  await page.route(`**/api/contracts/${versionId}/formal-files/final`, (route) => {
    finalAssociationAttempts += 1;
    uploadedFinalBody = route.request().postDataJSON() as Record<string, unknown>;
    if (finalAssociationAttempts === 1) {
      return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "关联暂时失败" }) });
    }
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ id: "formal-final-1" }) });
  });
  const retiredSealWrites: string[] = [];
  let returnFinalBody: Record<string, unknown> | null = null;
  let confirmFinalBody: Record<string, unknown> | null = null;
  for (const path of ["seal-approval", "seal/approve", "seal/complete"]) {
    await page.route(`**/api/contracts/${versionId}/${path}`, (route) => {
      retiredSealWrites.push(path);
      return route.fulfill({ status: 410, json: { code: "OLD_WRITE_ENTRY_RETIRED" } });
    });
  }
  await page.route(`**/api/contracts/${versionId}/formal-files/final/return`, (route) => {
    returnFinalBody = route.request().postDataJSON() as Record<string, unknown>;
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ status: "seal_approved_pending_archive" }) });
  });
  await page.route(`**/api/contracts/${versionId}/formal-files/final/confirmation`, (route) => {
    confirmFinalBody = route.request().postDataJSON() as Record<string, unknown>;
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ status: "effective" }) });
  });

  await login(page);
  await page.goto("/contracts/HT-GOVERNED-001");
  await page.locator(".detail-navigation").getByText("凭证资料", { exact: true }).click();

  await expect(page.getByRole("heading", { name: "签署与归档证据" })).toBeVisible();
  const evidenceCards = page.locator(".formal-evidence-grid");
  await expect(evidenceCards.getByText("审批前乙方签章版", { exact: true })).toBeVisible();
  await expect(evidenceCards.getByText("双方最终签署版", { exact: true })).toBeVisible();
  await expect(evidenceCards.getByText("合同审批单", { exact: true })).toBeVisible();
  const finalUploadGroup = page.locator(".action-group").filter({ hasText: "上传双方最终版" });
  await expect(finalUploadGroup.getByRole("button", { name: "上传双方最终版" })).toBeVisible();
  await expect(page.getByRole("button", { name: "确认归档" })).toHaveCount(0);
  await evidenceCards.getByText("审批前乙方签章版", { exact: true }).locator("xpath=ancestor::article")
    .getByRole("button", { name: "下载文件" }).click();
  await expect(page.getByText("确认下载合同正式文件？", { exact: true })).toBeVisible();
  const approvalOriginalDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "确认下载" }).click();
  await expect.poll(() => approvalOriginalDownloadBody).toEqual({
    confirmationPassword: "",
    downloadReason: ""
  });
  expect((await approvalOriginalDownload).suggestedFilename()).toBe("审批前乙方签章版.pdf");

  for (const viewport of governedViewports) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => new Promise<void>((resolveFrame) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()));
    }));
    await expectNoDocumentHorizontalOverflow(page);
    await expectNoNestedHorizontalScrollers(page);
  }

  await finalUploadGroup.locator('input[type="file"]').setInputFiles({
    name: "双方最终版.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.7 governed-final")
  });
  const finalDeclarationCheckboxes = finalUploadGroup.locator(".t-checkbox");
  await expect(finalDeclarationCheckboxes).toHaveCount(6);
  for (let index = 0; index < 6; index += 1) {
    await finalDeclarationCheckboxes.nth(index).click();
  }
  await finalUploadGroup.getByRole("button", { name: "上传双方最终版" }).click();
  await expect(page.getByText("确认上传双方最终版？", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "确认上传" }).click();
  await expect.poll(() => uploadedFinalBody).toEqual({
    fileId: "private-final-file",
    sourceRevision: 7,
    firstPartySignedOrStamped: true,
    companySealCompleted: true,
    crossPageSealCompleted: true,
    signingDateCompleted: true,
    onlyPermittedSignatureChanges: true,
    documentOrderConfirmed: true
  });
  await expect(page.getByText("操作未完成", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "确认上传" }).click();
  await expect.poll(() => finalAssociationAttempts).toBe(2);
  await expect.poll(() => privateFinalUploadRequests).toBe(1);

  for (const obsolete of [
    { key: "approve_seal", label: "同意用章", status: "待同意用章" },
    { key: "complete_seal", label: "确认已完成我方签署与盖章", status: "我方签署盖章中" }
  ]) {
    detail = governedDetail({
      status: obsolete.status,
      actions: [action(obsolete.key, obsolete.label, "primary", true)],
      primaryAction: obsolete.key,
      formalFiles: [approvalOriginal()],
      disabledReasons: ["旧用章办理已停止，请联系合同部核对原记录"]
    });
    await page.goto("/contracts/HT-GOVERNED-001");
    await page.locator(".detail-navigation").getByText("流程办理", { exact: true }).click();
    await expect(page.getByText("旧用章办理已停止，请联系合同部核对原记录", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: obsolete.label, exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "确认已盖章", exact: true })).toHaveCount(0);
    await page.locator(".detail-navigation").getByText("凭证资料", { exact: true }).click();
    await expect(evidenceCards.getByText("审批前乙方签章版", { exact: true })).toBeVisible();
  }
  expect(retiredSealWrites).toEqual([]);

  detail = governedDetail({
    status: "待最终版归档确认",
    actions: [
      action("return_final_contract", "退回补正", "danger", true),
      action("confirm_final_contract", "确认归档", "primary", true)
    ],
    primaryAction: "confirm_final_contract",
    formalFiles: [approvalOriginal(), mutuallySignedFinal()],
    sealTask: sealTask()
  });
  await page.goto("/contracts/HT-GOVERNED-001");
  await page.locator(".detail-navigation").getByText("凭证资料", { exact: true }).click();
  const finalReviewGroup = page.locator(".action-group").filter({ hasText: "双方最终版复核" });
  await finalReviewGroup.getByRole("button", { name: "退回补正" }).click();
  await expect(page.getByText("确认退回双方最终版补正？", { exact: true })).toBeVisible();
  await page.getByPlaceholder("说明本次操作原因").fill("扫描件缺少附件页");
  await page.getByRole("button", { name: "确认退回补正" }).click();
  await expect.poll(() => returnFinalBody).toEqual({
    formalFileId: "final-file-1",
    reason: "扫描件缺少附件页"
  });

  const confirmationCheckboxes = finalReviewGroup.locator(".t-checkbox");
  await expect(confirmationCheckboxes).toHaveCount(6);
  for (let index = 0; index < 6; index += 1) await confirmationCheckboxes.nth(index).click();
  await finalReviewGroup.getByRole("button", { name: "确认归档" }).click();
  await expect(page.getByText("确认双方最终版并归档？", { exact: true })).toBeVisible();
  await expect(page.getByPlaceholder("用于确认当前操作者身份")).toHaveCount(0);
  await page.getByRole("button", { name: "确认归档" }).last().click();
  await expect.poll(() => confirmFinalBody).toEqual({
    formalFileId: "final-file-1",
    ...finalDeclaration()
  });
});

test("综合部主管仅对当前并联审批轮次确认已盖章", async ({ page }) => {
  const modernVersionId = "11111111-1111-4111-8111-111111111111";
  await installLoginRoutes(page, ["comprehensive_director"], modernVersionId);
  const lifecycle: Extract<ContractV2LifecycleReadModel, { status: "ready" }> = {
    protocolVersion: 2,
    contractVersionId: modernVersionId,
    webWriteReleased: true,
    status: "ready",
    source: "generated_approval",
    scope: "inside_original",
    actorUserId: "governance-user-1",
    approvalInstanceId: "22222222-2222-4222-8222-222222222222",
    sealTaskId: "33333333-3333-4333-8333-333333333333",
    ...documentCoordinates,
    state: "pending_seal",
    sealAction: { key: "confirm_seal_v2", eligible: true, enabled: true, reason: null },
    archiveAction: { key: "archive_signed_v2", eligible: false, enabled: false, reason: null },
    sealOutcome: { status: "pending", completedAt: null, completedByUserId: null },
    approvalSource: { status: "references_ready" },
    signedFilePolicy: { mimeType: "application/pdf", minCount: 1, maxCount: 20, ordered: true }
  };
  const sealRequests: unknown[] = [];
  await page.route((url) => url.pathname === "/api/contracts/HT-GOVERNED-001", (route) => route.fulfill({
    json: {
      ...governedDetail({
        actions: [action("approve_seal", "同意用章", "primary", true)],
        primaryAction: "approve_seal"
      }),
      contractVersionId: modernVersionId,
      v2Lifecycle: lifecycle
    }
  }));
  await page.route(`**/api/contracts/${modernVersionId}/change-eligibility`, (route) => route.fulfill({
    json: { eligible: false, reason: "当前版本尚未生效", currentEffective: null, activeChange: null }
  }));
  for (const path of ["seal-approval", "seal/approve", "seal/complete"]) {
    await page.route(`**/api/contracts/${modernVersionId}/${path}`, (route) => {
      sealRequests.push(path);
      return route.fulfill({ status: 410, json: { code: "OLD_WRITE_ENTRY_RETIRED" } });
    });
  }
  await page.route(`**/api/contracts/${modernVersionId}/seal-confirmation`, (route) => {
    sealRequests.push(route.request().postDataJSON());
    lifecycle.state = "pending_archive";
    lifecycle.sealAction.enabled = false;
    lifecycle.sealOutcome = {
      status: "completed", completedAt: "2026-07-17T01:00:00.000Z", completedByUserId: lifecycle.actorUserId
    };
    return route.fulfill({ status: 201, json: {
      contractVersionId: modernVersionId, approvalInstanceId: lifecycle.approvalInstanceId,
      sealTaskId: lifecycle.sealTaskId, status: "seal_approved_pending_archive"
    } });
  });

  await login(page);
  await page.goto("/contracts/HT-GOVERNED-001");
  await expect(page.getByRole("button", { name: "同意用章", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "确认已盖章", exact: true }).click();
  await page.getByRole("button", { name: "确认办理", exact: true }).click();
  await expect.poll(() => sealRequests).toEqual([{
    expectedApprovalInstanceId: lifecycle.approvalInstanceId,
    expectedSealTaskId: lifecycle.sealTaskId,
    ...documentCoordinates,
    confirmed: true
  }]);
  await expect(page.getByRole("button", { name: "确认已盖章", exact: true })).toHaveCount(0);
});

test("合同经办人兼合同部主管仅按服务端自审能力完成合同部节点", async ({ page }) => {
  const selfReviewAction = {
    ...action("review_approval", "处理合同审批", "primary", true),
    requiresSelfReviewConfirmation: true
  };
  const detail = {
    ...governedDetail({
      status: "合同审批中",
      actions: [selfReviewAction],
      primaryAction: "review_approval"
    }),
    availableActionKeys: ["review_approval"],
    lifecycleUpdatedAt: "2026-08-08T00:00:00.000Z",
    reviewApprovalContext: {
      expectedContractUpdatedAt: "2026-08-08T00:00:00.000Z",
      expectedApprovalInstanceId: "approval-self-review-1",
      expectedNodeIndex: 0,
      expectedApprovalUpdatedAt: "2026-08-08T00:00:01.000Z"
    }
  };
  let reviewBody: Record<string, unknown> | null = null;

  await installLoginRoutes(page, ["contract_staff", "contract_director"]);
  await page.route("**/api/approval-delegations/user-options", (route) => route.fulfill({
    contentType: "application/json",
    body: "[]"
  }));
  await page.route(`**/api/contracts/${versionId}/change-eligibility`, (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ eligible: false, reason: "当前版本尚未生效", currentEffective: null, activeChange: null })
  }));
  await page.route("**/api/contracts/HT-GOVERNED-001", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify(detail)
  }));
  await page.route(`**/api/contracts/${versionId}/approval`, (route) => {
    reviewBody = route.request().postDataJSON() as Record<string, unknown>;
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ status: "in_approval" }) });
  });

  await login(page);
  await page.goto("/contracts/HT-GOVERNED-001");
  await page.locator(".detail-navigation").getByText("流程办理", { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "自审原因" })).toBeVisible();
  await page.getByRole("textbox", { name: "自审原因" })
    .fill("项目合同经办与合同部主管由本人兼任");
  await page.getByRole("button", { name: "通过" }).click();
  await expect(page.getByText("确认通过合同审批？", { exact: true })).toBeVisible();
  await page.getByPlaceholder("用于确认当前操作者身份").fill("Governance@2026");
  await page.getByRole("button", { name: "确认通过" }).click();
  await expect.poll(() => reviewBody).toEqual({
    decision: "approve",
    selfReviewReason: "项目合同经办与合同部主管由本人兼任",
    confirmationPassword: "Governance@2026",
    expectedContractUpdatedAt: "2026-08-08T00:00:00.000Z",
    expectedApprovalInstanceId: "approval-self-review-1",
    expectedNodeIndex: 0,
    expectedApprovalUpdatedAt: "2026-08-08T00:00:01.000Z"
  });
});

test("当前合同部主管经办人仅在服务端授权后确认自己的双方最终版", async ({ page }) => {
  const detail = {
    ...governedDetail({
      status: "待最终版归档确认",
      actions: [action("confirm_final_contract", "确认归档", "primary", true)],
      primaryAction: "confirm_final_contract",
      formalFiles: [
        approvalOriginal(),
        { ...mutuallySignedFinal(), uploadedByUserId: "governance-user-1" }
      ]
    }),
    availableActionKeys: ["confirm_final_contract"]
  };
  let confirmationBody: Record<string, unknown> | null = null;

  await installLoginRoutes(page, ["contract_director"]);
  await page.route("**/api/approval-delegations/user-options", (route) => route.fulfill({
    contentType: "application/json",
    body: "[]"
  }));
  await page.route(`**/api/contracts/${versionId}/change-eligibility`, (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ eligible: false, reason: "当前版本尚未生效", currentEffective: null, activeChange: null })
  }));
  await page.route("**/api/contracts/HT-GOVERNED-001", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify(detail)
  }));
  await page.route(`**/api/contracts/${versionId}/formal-files/final/confirmation`, (route) => {
    confirmationBody = route.request().postDataJSON() as Record<string, unknown>;
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ status: "effective" }) });
  });

  await login(page);
  await page.goto("/contracts/HT-GOVERNED-001");
  await page.locator(".detail-navigation").getByText("凭证资料", { exact: true }).click();
  const finalReviewGroup = page.locator(".action-group").filter({ hasText: "双方最终版复核" });
  await expect(finalReviewGroup.getByRole("button", { name: "确认归档" })).toBeVisible();
  const confirmations = finalReviewGroup.locator(".t-checkbox");
  await expect(confirmations).toHaveCount(6);
  for (let index = 0; index < 6; index += 1) await confirmations.nth(index).click();
  await finalReviewGroup.getByRole("button", { name: "确认归档" }).click();
  await expect(page.getByText("确认双方最终版并归档？", { exact: true })).toBeVisible();
  await expect(page.getByPlaceholder("用于确认当前操作者身份")).toHaveCount(0);
  await page.getByRole("button", { name: "确认归档" }).last().click();
  await expect.poll(() => confirmationBody).toEqual({
    formalFileId: "final-file-1",
    ...finalDeclaration()
  });
});

for (const roleKey of ["finance_staff", "comprehensive_director"]) {
test(`${roleKey} 只读查看合同不请求变更资格且不暴露写入动作`, async ({ page }) => {
  let changeEligibilityRequests = 0;
  await installLoginRoutes(page, [roleKey]);
  await page.route("**/api/approval-delegations/user-options", (route) => route.fulfill({
    contentType: "application/json",
    body: "[]"
  }));
  await page.route(`**/api/contracts/${versionId}/change-eligibility`, (route) => {
    changeEligibilityRequests += 1;
    return route.fulfill({ status: 500 });
  });
  await page.route("**/api/contracts/HT-FINANCE-READONLY", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ ...governedDetail(), id: "HT-FINANCE-READONLY", availableActions: [
      action("download_approval_form", "下载审批单", "normal", true)
    ], primaryAction: "download_approval_form" })
  }));

  await login(page);
  await page.goto("/contracts/HT-FINANCE-READONLY");
  await expect(page.getByRole("button", { name: "发起变更/补充协议" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "上传双方最终版" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "确认归档" })).toHaveCount(0);
  await expect.poll(() => changeEligibilityRequests).toBe(0);
});
}

test("上传返回时切换合同仍保留原合同暂存文件且不关联新合同", async ({ page }) => {
  await installLoginRoutes(page, ["contract_staff"]);
  await page.route("**/api/approval-delegations/user-options", (route) => route.fulfill({ contentType: "application/json", body: "[]" }));
  await page.route("**/api/contracts/*/change-eligibility", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ eligible: false, reason: "当前版本尚未生效", currentEffective: null, activeChange: null })
  }));
  await page.route("**/api/contracts/HT-GOVERNED-001", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(governedDetail()) }));
  await page.route("**/api/contracts/HT-GOVERNED-B", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ ...governedDetail(), id: "HT-GOVERNED-B", contractVersionId: "version-governed-b", title: "HT-GOVERNED-B · 合同 B" })
  }));
  let heldUpload: import("@playwright/test").Route | null = null;
  let uploadRequests = 0;
  const versionAAssociations: unknown[] = [];
  let versionBAssociations = 0;
  await page.route("**/api/files", (route) => {
    uploadRequests += 1;
    heldUpload = route;
  });
  await page.route(`**/api/contracts/${versionId}/formal-files/final`, (route) => {
    versionAAssociations.push(route.request().postDataJSON());
    return route.fulfill({ json: { id: "formal-final-a" } });
  });
  await page.route("**/api/contracts/version-governed-b/formal-files/final", (route) => {
    versionBAssociations += 1;
    return route.fulfill({ status: 500 });
  });

  await login(page);
  await page.goto("/contracts/HT-GOVERNED-001");
  await page.locator(".detail-navigation").getByText("凭证资料", { exact: true }).click();
  const uploadGroup = page.locator(".action-group").filter({ hasText: "上传双方最终版" });
  await uploadGroup.locator('input[type="file"]').setInputFiles({ name: "A.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-A") });
  for (let index = 0; index < 6; index += 1) await uploadGroup.locator(".t-checkbox").nth(index).click();
  await uploadGroup.getByRole("button", { name: "上传双方最终版" }).click();
  await page.getByRole("button", { name: "确认上传" }).click();
  await expect.poll(() => heldUpload !== null).toBe(true);
  await page.evaluate(() => {
    history.pushState(history.state, "", "/contracts/HT-GOVERNED-B");
    window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
  });
  await expect(page.getByRole("heading", { name: /合同 B/u })).toBeVisible();
  const upload = heldUpload as import("@playwright/test").Route | null;
  if (!upload) throw new Error("未收到私有文件上传请求");
  await upload.fulfill({ contentType: "application/json", body: JSON.stringify({ id: "file-staged-a" }) });
  await expect(page.getByText(/合同已切换，已停止关联暂存文件/u)).toBeVisible();
  await page.locator(".detail-navigation").getByText("凭证资料", { exact: true }).click();
  await expect(uploadGroup.getByRole("button", { name: "上传双方最终版" })).toBeVisible();
  expect(versionBAssociations).toBe(0);
  expect(versionAAssociations).toEqual([]);

  await page.goBack();
  await expect(page.getByRole("heading", { name: /受治理材料采购合同/u })).toBeVisible();
  await page.locator(".detail-navigation").getByText("凭证资料", { exact: true }).click();
  await uploadGroup.getByRole("button", { name: "上传双方最终版" }).click();
  await page.getByRole("button", { name: "确认上传" }).click();
  await expect.poll(() => versionAAssociations).toEqual([
    { fileId: "file-staged-a", sourceRevision: 7, ...finalDeclaration() }
  ]);
  expect(versionBAssociations).toBe(0);
  expect(uploadRequests).toBe(1);
});

async function installLoginRoutes(page: Page, roleKeys: string[], contractVersionId = "version-governed-*") {
  for (const path of ["projects", "approval-delegations/user-options", `contracts/${contractVersionId}/work-completions`]) {
    await page.route(`**/api/${path}`, (route) => route.fulfill({ json: [] }));
  }
  await page.route(`**/api/contracts/${contractVersionId}/duty-sms`, (route) => route.fulfill({ json: [] }));
  await page.route("**/api/approval-forms/contract_seal/seal-task-1/capability", (route) =>
    route.fulfill({ json: { available: false } })
  );
  await page.route(`**/api/approval-progress?businessType=contract_version&businessId=${contractVersionId}`, (route) =>
    route.fulfill({ json: { items: [], nextCursor: null } })
  );
  await page.route("**/api/auth/login", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      user: {
        id: "governance-user-1", name: "合同治理验收用户", phone: "13900000000",
        mustChangePassword: false, roleKeys, globalRoleKeys: roleKeys
      },
      tokens: { accessToken: "governance-access", refreshToken: "governance-refresh", expiresIn: 900 }
    })
  }));
  await page.route((url) => url.pathname === "/api/me/work-items", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      generatedAt: "2026-07-17T00:00:00.000Z", visibleProjectCount: 1,
      queues: { pending: [], blocked: [], started: [] },
      approvalCenter: { pendingApproval: [], startedByMe: [], handledByMe: [], delegatedToMe: [], overdueReminder: [] }
    })
  }));
}

async function login(page: Page) {
  await page.goto("/login");
  await page.getByPlaceholder("请输入手机号").fill("13900000000");
  await page.getByPlaceholder("请输入密码").fill("Governance@2026");
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page.getByRole("heading", { name: "工作台" })).toBeVisible();
}

function governedDetail(options: {
  status?: string;
  actions?: ReturnType<typeof action>[];
  primaryAction?: string | null;
  formalFiles?: ReturnType<typeof approvalOriginal>[];
  sealTask?: ReturnType<typeof sealTask>;
  disabledReasons?: string[];
} = {}) {
  const availableActions = options.actions ?? [
    action("upload_final_contract", "上传双方最终版", "primary", true),
    action("download_approval_form", "下载审批单", "normal", true)
  ];
  return {
    id: "HT-GOVERNED-001",
    contractVersionId: versionId,
    draftRevision: 7,
    ...documentCoordinates,
    title: "HT-GOVERNED-001 · 受治理材料采购合同",
    meta: [{ label: "当前状态", value: options.status ?? "待上传双方最终版", tone: "warning" }],
    baseInfo: [{ label: "合同金额", value: "¥100,000.00" }],
    effectivenessSteps: [],
    paymentTermStages: [],
    settlementBlockMessage: "合同尚未生效，暂不可发起结算。",
    settlementPayment: { summary: [], settlementRows: [], paymentRows: [], calculationNote: "" },
    archiveFiles: [],
    formalFiles: options.formalFiles ?? [approvalOriginal()],
    sealTask: options.sealTask ?? sealTask(),
    approvalTimeline: [],
    availableActions,
    availableActionKeys: availableActions.filter(({ enabled }) => enabled).map(({ key }) => key),
    primaryAction: options.primaryAction ?? "upload_final_contract",
    disabledReasons: options.disabledReasons ?? [],
    chainLinks: [],
    changeVersions: []
  };
}

function approvalOriginal() {
  return {
    ...documentCoordinates,
    formalFileId: "approval-original-1", purpose: "approval_original", fileId: "approval-file-1",
    fileName: "审批前乙方签章版.pdf", pageCount: 12, sourceRevision: 7, status: "active",
    uploadedByUserId: "governance-user-1", confirmedByUserId: null, confirmedAt: null
  };
}

function mutuallySignedFinal() {
  return {
    ...documentCoordinates,
    formalFileId: "final-file-1", purpose: "mutually_signed_final", fileId: "final-file-object-1",
    fileName: "双方最终版.pdf", pageCount: 12, sourceRevision: 7, status: "active",
    uploadedByUserId: "handler-user-1", confirmedByUserId: null, confirmedAt: null
  };
}

function sealTask() {
  return {
    id: "seal-task-1", status: "completed", handlerUserId: "governance-user-1",
    approvedByUserId: "director-1", approvedAt: "2026-07-17T00:00:00.000Z",
    completedByUserId: "governance-user-1", completedAt: "2026-07-17T01:00:00.000Z"
  };
}

function completionDeclaration() {
  return {
    firstPartySignedOrStamped: true,
    companySealCompleted: true,
    crossPageSealCompleted: true,
    signingDateCompleted: true
  };
}

function finalDeclaration() {
  return {
    ...completionDeclaration(),
    onlyPermittedSignatureChanges: true,
    documentOrderConfirmed: true
  };
}

function action(key: string, label: string, kind: "primary" | "normal" | "danger", enabled: boolean) {
  return { key, label, kind, enabled, disabledReason: null };
}
