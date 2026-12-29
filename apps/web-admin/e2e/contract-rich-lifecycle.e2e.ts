import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import type { ContractDetailReadModel, ContractV2LifecycleReadModel } from "@jiangkong/shared-domain";
import type { ContractSignedArchiveV2Payload } from "../src/api/core-flow-read.api";
import type { ContractRichBodyDocument, ContractRichTemplateContent } from "../src/api/contract-workbench.api";

import type { SimpleContractFile, SimpleContractForm } from "../src/api/simple-contract-workbench.api";
import { emptyNotionBill } from "../src/pages/contracts/workbench/notion-bill.utils";

const contractId = "11111111-1111-4111-8111-111111111111";
const versionId = "22222222-2222-4222-8222-222222222222";
const roundId = "33333333-3333-4333-8333-333333333333";
const sealId = "44444444-4444-4444-8444-444444444444";
const bodyFileId = "55555555-5555-4555-8555-555555555555";
const scanFileId = "66666666-6666-4666-8666-666666666666";
const signedFileId = "77777777-7777-4777-8777-777777777777";
const archiveId = "88888888-8888-4888-8888-888888888888";
const title = "滨河产业园二期钢材采购合同";
const code = "HT-20261206-001";
const userId = "contract-handler";
const signDate = "2026-12-06T02:00:00.000Z";
const draftPath = `/contract-drafts/${versionId}`;
const contractPath = `/contracts/${versionId}`;
const password = "Synthetic@2026";
const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

function samplePdf(label: string) {
  const stream = `BT /F1 18 Tf 50 790 Td (${label}) Tj ET\n`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, "0");
  });
  return Buffer.from(pdf + `xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => `${offset} 00000 n \n`).join("")}` +
    `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`);
}

const bodyPdf = samplePdf("Contract body");
const approvalPdf = samplePdf("Contract approval record");
const scan = { name: "乙方盖章回传.pdf", mimeType: "application/pdf", buffer: samplePdf("Party B stamped copy") };
const signed = { name: "双方盖章最终合同.pdf", mimeType: "application/pdf", buffer: samplePdf("Mutually signed contract") };

async function mountLifecycleApi(page: Page, variant: "inside" | "outside" | "upward" | "change" = "inside") {
  const relationship = variant === "change" ? "inside" : variant;
  const templateKey = variant === "change" ? "change_supplement" : "material_purchase";
  const projectId = "riverside-project";
  let form: SimpleContractForm = {
    contractName: title, contractNo: code, contractTypeKey: templateKey,
    contractRelationship: relationship === "outside" ? "affiliate" : relationship === "upward" ? "upward" : "in_ledger",
    partyA: { name: "滨河建设公司" }, partyB: { name: "滨河钢材公司" }, amountYuan: 240000, taxRatePercent: "13",
    invoiceType: "增值税专用发票", pricingMode: "固定总价", signDate: "2026-12-06", startDate: "", endDate: "",
    deliveryLocation: "滨河产业园二期东门", qualityRequirement: "", settlementMethod: "按验收数量结算",
    paymentTermsText: "验收并收到发票后 30 日内支付。", extraClausesText: ""
  };
  const workbench = {
    contract: { id: contractId, name: title, projectId },
    version: { id: versionId, changeType: "original", draftRevision: 1, documentContentRevision: 0,
      documentContentFingerprint: null as string | null, updatedAt: signDate },
    notionBill: emptyNotionBill(),
    qualificationFiles: [] as SimpleContractFile[],
    counterpartyScans: [] as SimpleContractFile[]
  };
  type Stage = "draft" | "in_approval" | "approved_pending_seal" | "seal_approved_pending_archive" | "effective";
  let stage: Stage = "draft";
  let document: ContractRichBodyDocument | null = null;
  let smsRetried = false;
  let archiveUploaded = false;
  let archiveIntent: ContractSignedArchiveV2Payload | null = null;
  let actor = { id: userId, name: "合同经办人陈工", role: "contract_staff" };
  const calls = { submitted: 0, sealed: 0, archived: 0, saved: 0, pdf: 0, sms: 0, approvalPdf: 0 };
  const unexpectedWrites: string[] = [];
  const docTitle = `《${title}》-合同正文.pdf`;
  const files = () => {
    const hasCoreFields = Boolean(form.partyA.name && form.partyB.name && form.amountYuan && form.amountYuan > 0);
    const hasCounterpartyScan = workbench.counterpartyScans.length > 0;
    return { qualificationFiles: workbench.qualificationFiles, counterpartyScans: workbench.counterpartyScans, readiness: {
      canSaveDraft: stage === "draft", hasCoreFields, hasRichBody: Boolean(document), hasCounterpartyScan,
      canSubmitApproval: stage === "draft" && hasCoreFields && Boolean(document) && hasCounterpartyScan, missingForApproval: []
    } };
  };
  const snapshot = () => ({ ...workbench, ...files(), version: { ...workbench.version, status: stage }, form, richBody: document, richBodyStale: false });

  function updatedBody(html: string) {
    const revision = workbench.version.documentContentRevision + 1;
    const contentSha256 = sha(JSON.stringify([title, html]));
    workbench.version.documentContentRevision = revision;
    workbench.version.documentContentFingerprint = contentSha256;
    document = {
      schemaVersion: 1, title, templateKey, html, plainTextExcerpt: "滨河产业园二期",
      contentSha256, revision, sourceFormSha256: sha(title), updatedAt: signDate, generatedAt: signDate, updatedByUserId: userId,
      pdfFileId: null, pdfFileName: null, pdfSha256: null, pdfSizeBytes: null
    };
    return { document, formChangedSinceGenerate: false };
  }

  function detail(): ContractDetailReadModel {
    const canDownload = stage === "in_approval";
    const canSeal = stage === "approved_pending_seal" && actor.role === "comprehensive_director";
    const canArchive = stage === "seal_approved_pending_archive" && actor.role === "contract_staff";
    const context: Extract<ContractV2LifecycleReadModel, { status: "ready" }> = {
      protocolVersion: 2, status: "ready", source: "generated_approval", scope: "inside_original",
      contractVersionId: versionId, actorUserId: actor.id, approvalInstanceId: roundId, sealTaskId: sealId,
      documentContentRevision: document!.revision, documentContentFingerprint: document!.contentSha256,
      webWriteReleased: stage !== "effective",
      state: stage === "effective" ? "archived" : stage === "seal_approved_pending_archive" ? "pending_archive" : "pending_seal",
      sealAction: { key: "confirm_seal_v2", eligible: canSeal, enabled: canSeal, reason: null },
      archiveAction: { key: "archive_signed_v2", eligible: canArchive, enabled: canArchive, reason: null },
      sealOutcome: stage === "seal_approved_pending_archive" || stage === "effective"
        ? { status: "completed", completedAt: signDate, completedByUserId: "seal-director" }
        : { status: "pending", completedAt: null, completedByUserId: null },
      approvalSource: { status: "references_ready" },
      signedFilePolicy: { mimeType: "application/pdf", minCount: 1, maxCount: 20, ordered: true }
    };
    return {
      id: code, contractVersionId: versionId, title: `${code} · ${title}`,
      richBodyDocument: { title, revision: document!.revision, pdfFileName: docTitle },
      richBodyLifecycle: { status: stage, counterpartySignedFiles: [{ fileId: scanFileId, originalName: scan.name }] },
      meta: [{ label: "当前状态", value: stage === "effective" ? "已归档生效" : stage === "in_approval" ? "审批中" :
        canSeal ? "待确认已盖章" : "待签章归档", tone: stage === "effective" ? "success" : "warning" }],
      baseInfo: [], effectivenessSteps: [], paymentTermStages: [], settlementBlockMessage: "",
      settlementPayment: { summary: [], settlementRows: [], paymentRows: [], calculationNote: "" },
      archiveFiles: stage === "effective" ? [{ archiveRecordId: archiveId, archiveProtocolVersion: 2, evidenceId: archiveId,
        displayOrder: 0, fileId: signedFileId, fileName: signed.name, mimeType: signed.mimeType, sizeBytes: signed.buffer.length,
        status: "confirmed", statusLabel: "已归档", uploadedByName: "合同经办人陈工", createdAt: signDate,
        confirmedByName: "合同经办人陈工", confirmedAt: signDate, canDownload: true, disabledReason: null }] : [],
      formalFiles: [], approvalTimeline: [], disabledReasons: [], chainLinks: [],
      availableActions: canDownload ? [{ key: "download_approval_form", label: "下载合同审批单", kind: "normal", enabled: true, disabledReason: null }] : [],
      availableActionKeys: canDownload ? ["download_approval_form"] : [], primaryAction: null, changeVersions: [],
      ...(stage !== "in_approval" && { v2Lifecycle: context }),
      documentContentRevision: document!.revision, documentContentFingerprint: document!.contentSha256,
      reviewApprovalContext: null, withdrawApprovalContext: null
    };
  }

  await page.route("**/api/**", async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const path = pathname.slice(4);
    const method = request.method();
    const json = (value: unknown, status = 200) => route.fulfill({ status, json: value });
    const pdf = (bytes: Buffer, name: string) => route.fulfill({
      contentType: "application/pdf", headers: { "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}` }, body: bytes
    });
    async function upload(file: typeof signed, id: string) {
      const form = await new Request(request.url(), { method: "POST", headers: request.headers(),
        body: new Uint8Array(request.postDataBuffer()!) }).formData();
      const uploaded = form.get("file");
      expect(uploaded).toBeInstanceOf(File);
      if (typeof uploaded === "string" || !uploaded) throw new Error("缺少上传文件");
      expect(uploaded.name).toBe(file.name);
      expect(Buffer.from(await uploaded.arrayBuffer())).toEqual(file.buffer);
      if (path === draftPath + "/simple/files") {
        expect(new URL(request.url()).searchParams.get("purpose")).toBe("counterparty_scan");
        const file = { id, originalName: scan.name, sizeBytes: scan.buffer.length, mimeType: scan.mimeType,
          contentSha256: sha(scan.buffer), downloadUrl: `${draftPath}/simple/files/${id}` };
        workbench.counterpartyScans.push(file);
        workbench.version.draftRevision++;
        return json({ ...files(), file }, 201);
      }
      expect(Boolean(form.get("idempotencyKey"))).toBe(true);
      return json({ id, originalName: file.name, mimeType: file.mimeType, sizeBytes: file.buffer.length }, 201);
    }

    if (path === "/auth/login") return json({
      user: { id: actor.id, roleKeys: [actor.role], globalRoleKeys: [actor.role], name: actor.name, phone: "13900000000", mustChangePassword: false },
      tokens: { accessToken: "synthetic", refreshToken: "synthetic", expiresIn: 900 }
    });
    if (path === "/me/work-items") return json({ visibleProjectCount: 1, queues: { pending: [], blocked: [], started: [] },
      approvalCenter: { pendingApproval: [], startedByMe: [], handledByMe: [], delegatedToMe: [], overdueReminder: [] } });
    if (path === "/projects/contract-create-options") return json([{ id: projectId, code: "BH", name: "滨河产业园二期" }]);
    if (path === "/contracts/create-capability") {
      expect(new URL(request.url()).searchParams.get("projectId")).toBe(projectId);
      return json({ projectId, availableActions: ["create_contract_draft"] });
    }
    if (path === `/projects/${projectId}/operating-profile`) return json({
      participatingCompanies: [{ companyEntityId: "company-a", companyName: "滨河建设公司", status: "active", effectiveFrom: signDate }],
      constructionEnterprise: null
    });
    if (path === "/contract-drafts/simple" && method === "POST") {
      const payload = request.postDataJSON();
      expect(payload.projectId).toBe(projectId);
      expect(payload.form.contractName).toBe(title);
      expect(payload.form.contractNo).toBe("");
      form = { ...payload.form, contractNo: code };
      workbench.notionBill = payload.notionBill;
      return json(snapshot(), 201);
    }
    if (path === draftPath + "/simple" && method === "GET") return json(snapshot());
    if (path === draftPath + "/simple" && method === "PUT") {
      const payload = request.postDataJSON();
      form = payload.form;
      workbench.notionBill = payload.notionBill;
      workbench.version.draftRevision++;
      return json(snapshot());
    }
    if (path === draftPath + "/rich-body" && method === "GET") return json({
      document, canEdit: stage === "draft", contractStatus: stage, formChangedSinceGenerate: false, recommendedTemplateKey: templateKey
    });
    if (path === draftPath + "/rich-body/generate" && method === "POST") {
      expect(request.postDataJSON()).toEqual({ templateKey, expectedRevision: 0 });
      return json(updatedBody(`<h1>${title}</h1><p>钢材送至滨河产业园二期东门。</p>`), 201);
    }
    if (path === draftPath + "/rich-body" && method === "PUT") {
      const payload = request.postDataJSON();
      expect(payload.expectedRevision).toBe(document?.revision);
      expect(payload.html).toContain("交货前一日联系现场材料员");
      calls.saved++;
      return json(updatedBody(payload.html));
    }
    if (path === draftPath + "/rich-body/pdf" && method === "POST" && document) {
      calls.pdf++;
      Object.assign(document, { pdfFileId: bodyFileId, pdfSha256: sha(bodyPdf), pdfSizeBytes: bodyPdf.length, pdfFileName: docTitle });
      return json({ pdfFileId: bodyFileId, pdfSha256: sha(bodyPdf), sizeBytes: bodyPdf.length, fileName: docTitle,
        revision: document.revision, contentSha256: document.contentSha256 }, 201);
    }
    if (path === draftPath + "/rich-body/pdf" && method === "GET" && document?.pdfFileId) return pdf(bodyPdf, docTitle);
    if (path === draftPath + "/simple/files" && method === "POST") return upload(scan, scanFileId);
    if (path === draftPath + "/simple/files/" + scanFileId && method === "DELETE") {
      workbench.counterpartyScans = [];
      workbench.version.draftRevision++;
      return json(files());
    }
    if (path === draftPath + "/submission" && method === "POST") {
      expect(stage).toBe("draft");
      expect(workbench.counterpartyScans.map(file => file.id)).toEqual([scanFileId]);
      expect(request.postDataJSON()).toEqual({
        bodySource: "rich_html_pdf", counterpartySignedFileIds: [scanFileId], submissionProtocolVersion: 2,
        expectedRevision: workbench.version.draftRevision, documentContentRevision: document?.revision,
        documentContentFingerprint: document?.contentSha256, idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/u)
      });
      calls.submitted++;
      stage = "in_approval";
      return json({ contractVersionId: versionId, approvalInstanceId: roundId, formalCode: code, status: stage }, 201);
    }
    if (path === `/contracts/${contractId}` && stage !== "draft") return json(detail());
    const notice = { attemptId: "sms-1", dutyName: "合同审批", status: smsRetried ? "accepted" : "failed", canRetry: !smsRetried };
    if (path === contractPath + "/duty-sms") return json({ configured: true, notices: [notice] });
    if (path === contractPath + "/duty-sms/retry" && method === "POST") {
      expect(request.postDataJSON()).toEqual({ attemptId: notice.attemptId });
      smsRetried = true;
      calls.sms++;
      return json({ ...notice, status: "accepted", canRetry: false }, 201);
    }
    if (path === `/approval-forms/contract_version/${versionId}/capability` && method === "GET" && stage === "in_approval") {
      return json({ available: true, incomplete: true });
    }
    if (path === `/approval-forms/contract_version/${versionId}/download` && method === "POST" && stage === "in_approval") {
      calls.approvalPdf++;
      return pdf(approvalPdf, "合同审批单.pdf");
    }
    if (path === contractPath + "/seal-confirmation" && method === "POST") {
      expect(stage).toBe("approved_pending_seal");
      expect(actor.role).toBe("comprehensive_director");
      expect(request.postDataJSON()).toEqual({ expectedApprovalInstanceId: roundId, expectedSealTaskId: sealId,
        documentContentRevision: document?.revision, documentContentFingerprint: document?.contentSha256, confirmed: true });
      calls.sealed++;
      stage = "seal_approved_pending_archive";
      return json({ contractVersionId: versionId, approvalInstanceId: roundId, sealTaskId: sealId, status: stage }, 201);
    }
    if (path === "/files" && method === "POST" && stage === "seal_approved_pending_archive") {
      archiveUploaded = true;
      return upload(signed, signedFileId);
    }
    if (path === contractPath + "/signed-archive" && method === "POST") {
      expect(stage).toBe("seal_approved_pending_archive");
      expect(actor.role).toBe("contract_staff");
      expect(archiveUploaded).toBe(true);
      expect(request.postDataJSON()).toEqual({
        archiveProtocolVersion: 2, archiveSource: "generated_approval", idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/u),
        expectedApprovalInstanceId: roundId, expectedSealTaskId: sealId, documentContentRevision: document?.revision,
        documentContentFingerprint: document?.contentSha256, fileIds: [signedFileId], confirmedMatchingSignedDocument: true
      });
      archiveIntent = request.postDataJSON();
      calls.archived++;
      stage = "effective";
      return json({ archiveId, contractVersionId: versionId, status: stage, fileIds: [signedFileId] }, 201);
    }
    if (archiveIntent && path === `${contractPath}/archive-requests/${archiveIntent.idempotencyKey}` && method === "GET") {
      const body = archiveIntent;
      const requestSha256 = sha(JSON.stringify({
        versionId, actor: actor.id, archiveProtocolVersion: body.archiveProtocolVersion, archiveSource: body.archiveSource,
        idempotencyKey: body.idempotencyKey, expectedApprovalInstanceId: body.expectedApprovalInstanceId,
        expectedSealTaskId: body.expectedSealTaskId, documentContentRevision: body.documentContentRevision,
        documentContentFingerprint: body.documentContentFingerprint, fileIds: body.fileIds,
        confirmedMatchingSignedDocument: body.confirmedMatchingSignedDocument
      }));
      return json({ status: "archived", requestSha256, intent: body,
        result: { archiveId, contractVersionId: versionId, status: "effective", fileIds: body.fileIds } });
    }
    if (path === "/approval-progress") {
      if (stage === "in_approval" && new URL(request.url()).searchParams.get("businessType") === "contract_version") {
        const reviewer = { id: "approver-1", name: "董事长审批" };
        return json({
          items: [{
            id: roundId,
            businessType: "contract_version",
            businessId: versionId,
            title: `${code} · ${title}`,
            businessCode: code,
            projectName: "滨河产业园二期",
            applicant: { id: userId, name: "合同经办人陈工" },
            status: "pending",
            createdAt: signDate,
            currentNodeIndex: 0,
            currentNodeName: "合同审批",
            nodes: [{ name: "合同审批", mode: "或签", status: "处理中", participants: [reviewer], pending: [reviewer], legacyRoster: false }],
            pendingRecipients: [reviewer],
            viewerOnly: false,
            canHandle: false,
            reminderToken: "a".repeat(64),
            canRemind: false,
            reminderUnavailableReason: "本场景不发送短信",
            nextRemindAt: null,
            history: [],
            reminders: []
          }],
          nextCursor: null
        });
      }
      return json({ items: [], nextCursor: null });
    }
    if (method === "GET") return json([]);
    unexpectedWrites.push(`${method} ${path}`);
    return json({ message: "未配置该测试请求" }, 404);
  });

  return {
    calls, unexpectedWrites, savedScans: () => workbench.counterpartyScans,
    completeApprovals() {
      expect(stage).toBe("in_approval");
      stage = "approved_pending_seal";
      actor = { id: "seal-director", role: "comprehensive_director", name: "综合主管刘工" };
    },
    resumeAsHandler() {
      actor = { id: userId, name: "合同经办人陈工", role: "contract_staff" };
    }
  };
}

async function login(page: Page, path: string) {
  await page.context().clearCookies();
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await page.goto("/login?redirect=" + encodeURIComponent(path));
  await page.getByPlaceholder("请输入手机号").fill("13900000000");
  await page.getByPlaceholder("请输入密码").fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
}

test("合同员从在线起草办理到双方签章归档入台账", async ({ page }) => {
  const fixture = await mountLifecycleApi(page);
  await page.goto("/login");
  const detailPath = `/合同管理/${contractId}`;
  await login(page, "/合同工作台/新建?projectId=riverside-project&contractTypeKey=material_purchase");
  await page.getByLabel("合同名称", { exact: true }).fill(title);
  await expect(page.getByLabel("甲方单位")).toHaveValue("滨河建设公司");
  await page.getByLabel("乙方单位").fill("滨河钢材公司");
  await page.getByLabel("合同总金额（含税）").fill("240000");
  await page.getByRole("button", { name: "保存并前往第 2 步：生成正文 →", exact: true }).click();
  await expect.poll(() => decodeURIComponent(new URL(page.url()).pathname)).toBe(`/合同工作台/${versionId}`);
  const editor = page.getByRole("region", { name: "合同正文", exact: true });
  await test.step("生成、编辑、保存正文，预览并下载 A4 PDF", async () => {
    const paragraph = editor.locator(".tiptap p").filter({ hasText: "钢材送至滨河产业园二期东门。" });
    await paragraph.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText("交货前一日联系现场材料员。");
    await editor.getByRole("button", { name: "保存正文", exact: true }).click();
    await expect(editor.getByText("正文已保存", { exact: true })).toBeVisible();
    await editor.getByRole("button", { name: "预览 PDF", exact: true }).click();
    const preview = page.locator('iframe[title="合同正文 PDF 打印预览"]');
    await expect(preview).toHaveAttribute("src", /^blob:/u);
    await page.locator(".t-dialog").filter({ has: preview }).locator(".t-dialog__close").click();
    await expect(preview).toBeHidden();
    const downloading = page.waitForEvent("download");
    await editor.getByRole("button", { name: "生成并下载合同正文 PDF", exact: true }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe(`《${title}》-合同正文.pdf`);
    expect(await readFile((await download.path())!)).toEqual(bodyPdf);
  });

  await test.step("乙方盖章文件保存后确认提交审批", async () => {
    await page.getByRole("button", { name: /回传盖章件并审批/u }).click();
    const scans = page.getByRole("region", { name: "上传乙方盖章扫描件" });
    await scans.locator('input[type="file"]').setInputFiles(scan);
    await expect(scans.getByRole("button", { name: `删除 ${scan.name}`, exact: true })).toBeVisible();
    await page.getByRole("button", { name: "发起合同审批", exact: true }).last().click();
    await page.getByRole("button", { name: "确认发起审批", exact: true }).click();
    await expect.poll(() => decodeURIComponent(new URL(page.url()).pathname)).toBe(detailPath);
  });

  await test.step("详情显示审批中，流程办理可重试短信并从底部进度条下载审批单", async () => {
    await expect(page.getByText("审批中", { exact: true }).first()).toBeVisible();
    await page.getByRole("navigation", { name: "详情分区" }).getByText("流程办理", { exact: true }).click();
    const sms = page.getByRole("region", { name: "合同待办短信" });
    await expect(sms.getByText("发送失败", { exact: true })).toBeVisible();
    await sms.getByRole("button", { name: "重新发送提醒短信" }).click();
    await expect(sms.getByText("短信已发出，待对方接收确认", { exact: true })).toBeVisible();
    const progress = page.getByRole("region", { name: "完整审批进度", exact: true });
    const downloading = page.waitForEvent("download");
    await progress.getByRole("button", { name: "下载当前审批单 PDF（审批中）", exact: true }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe("合同审批单.pdf");
    expect(await readFile((await download.path())!)).toEqual(approvalPdf);
  });

  await test.step("审批完成后由综合主管确认我方盖章", async () => {
    fixture.completeApprovals();
    await login(page, detailPath);
    await page.getByRole("button", { name: "确认已盖章", exact: true }).click();
    await page.getByRole("button", { name: "确认办理", exact: true }).click();
    await expect(page.getByText("已核对盖章完成结果", { exact: true })).toBeVisible();
  });

  await test.step("合同员核对双方盖章原件并归档，合同生效", async () => {
    fixture.resumeAsHandler();
    await login(page, detailPath);
    await page.getByLabel("选择双方签章PDF", { exact: true }).setInputFiles(signed);
    await expect(page.getByText(signed.name, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "归档双方签章原件", exact: true }).click();
    await page.getByText("我已人工核对原件与本轮合同内容一致", { exact: true }).click();
    await page.getByRole("button", { name: "确认归档", exact: true }).click();
    await expect(page.getByText("双方签章原件已归档，合同已生效", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "前往合同台账查看", exact: true }).click();
    await expect.poll(() => decodeURIComponent(new URL(page.url()).pathname)).toBe("/合同台账");
  });
  expect(fixture.calls).toMatchObject({ submitted: 1, sealed: 1, archived: 1, saved: 1, sms: 1, approvalPdf: 1 });
  expect(fixture.calls.pdf).toBeGreaterThan(0);
  expect(fixture.unexpectedWrites).toEqual([]);
});

for (const variant of ["outside", "upward"] as const) {
  test(`${variant === "upward" ? "对上" : "施工企业对下"}合同可保存在线正文和管理乙方盖章件`, async ({ page }) => {
    const fixture = await mountLifecycleApi(page, variant);
    await page.goto("/login");
    await login(page, `/合同工作台/${contractId}?versionId=${versionId}`);
    await page.getByRole("button", { name: /生成和编辑正文/u }).click();
    const editor = page.getByRole("region", { name: "合同正文", exact: true });
    await editor.getByRole("button", { name: "一键生成正文", exact: true }).click();
    await expect(editor.getByText("正文已保存", { exact: true })).toBeVisible();
    const downloading = page.waitForEvent("download");
    await editor.getByRole("button", { name: "生成并下载合同正文 PDF", exact: true }).click();
    expect(await readFile((await (await downloading).path())!)).toEqual(bodyPdf);
    await page.getByRole("button", { name: /回传盖章件并审批/u }).click();
    const scans = page.getByRole("region", { name: "上传乙方盖章扫描件" });
    await scans.locator('input[type="file"]').setInputFiles(scan);
    const remove = scans.getByRole("button", { name: `删除 ${scan.name}`, exact: true });
    await expect(remove).toBeEnabled();
    await expect.poll(() => fixture.savedScans().map(file => file.id)).toEqual([scanFileId]);
    await remove.click();
    await expect.poll(() => fixture.savedScans()).toEqual([]);
    await expect(page.getByRole("button", { name: "发起合同审批", exact: true }).last()).toBeDisabled();
    expect(fixture.unexpectedWrites).toEqual([]);
  });
}

test("合同清单可键盘编辑、同步价税、管理多选标签和批量复制", async ({ page }) => {
  await mountLifecycleApi(page);
  await page.goto("/login");
  await login(page, `/合同工作台/${contractId}?versionId=${versionId}`);
  const bill = page.getByRole("region", { name: "合同清单", exact: true });
  await bill.getByRole("button", { name: "+ 添加一行", exact: true }).click();
  const name = bill.getByRole("textbox", { name: "第 1 行 名称", exact: true });
  await expect(name).toBeFocused();
  await name.fill("钢材");
  await name.press("Tab");
  const specification = bill.getByRole("textbox", { name: "第 1 行 规格型号", exact: true });
  await expect(specification).toBeFocused();
  await specification.fill("A12");
  await specification.press("Shift+Tab");
  await expect(name).toHaveValue("钢材");
  await bill.getByRole("button", { name: "第 1 行 数量", exact: true }).click();
  const quantity = bill.getByRole("textbox", { name: "第 1 行 数量", exact: true });
  await quantity.fill("3");
  await quantity.press("Tab");
  const tax = bill.getByRole("textbox", { name: "第 1 行 税率（%）", exact: true });
  await expect(tax).toBeFocused();
  await page.getByText("13%", { exact: true }).last().click();
  await bill.getByRole("button", { name: "第 1 行 含税单价（元）", exact: true }).click();
  const price = bill.getByRole("textbox", { name: "第 1 行 含税单价（元）", exact: true });
  await price.fill("113");
  await price.press("Enter");
  await expect(bill.getByRole("textbox", { name: "第 2 行 含税单价（元）", exact: true })).toBeFocused();
  await expect(bill.getByRole("button", { name: "第 1 行 含税合价（元）", exact: true })).toHaveText("339.00");
  await bill.getByRole("button", { name: "第 1 行 含税合价（元）", exact: true }).click();
  const amount = bill.getByRole("textbox", { name: "第 1 行 含税合价（元）", exact: true });
  await amount.fill("9");
  await amount.press("Tab");
  await bill.getByRole("button", { name: "手动金额，恢复自动计算", exact: true }).click();
  await expect(bill.getByRole("button", { name: "第 1 行 含税合价（元）", exact: true })).toHaveText("339.00");
  await expect(page.getByLabel(/合同总金额（含税）/u)).toHaveValue("339.00");
  await expect(page.getByText("已随清单自动汇总", { exact: true })).toBeVisible();
  await expect(page.getByText("不含税总金额", { exact: true }).locator("..")).toContainText("300.00");
  await expect(page.getByText("税金合计", { exact: true }).locator("..")).toContainText("39.00");
  await bill.getByRole("button", { name: "第 2 行 税率（%）", exact: true }).click();
  const secondTax = bill.getByRole("textbox", { name: "第 2 行 税率（%）", exact: true });
  await secondTax.fill("9");
  await secondTax.press("Tab");
  await expect(page.getByText("清单包含多档税率：9%、13%", { exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "税率", exact: true })).toBeEnabled();

  await bill.getByRole("button", { name: "+ 新增列", exact: true }).click();
  await page.getByPlaceholder("列名", { exact: true }).fill("材料分类");
  await page.getByLabel("列类型").click();
  await page.getByText("多选标签", { exact: true }).click();
  await page.getByRole("textbox", { name: "标签选项" }).fill("钢材，辅材");
  await page.getByRole("button", { name: "添加列", exact: true }).click();
  const tagCell = bill.getByRole("button", { name: "第 1 行 材料分类", exact: true });
  await tagCell.click();
  const newTag = page.getByRole("textbox", { name: "新标签", exact: true });
  await newTag.fill("要货急");
  await newTag.press("Enter");
  await expect(tagCell).toContainText("要货急");
  const firstCheckbox = bill.getByRole("checkbox", { name: "选择第 1 行", exact: true });
  await bill.locator("label.t-checkbox").filter({ has: page.getByRole("checkbox", { name: "选择第 1 行", exact: true }) }).click();
  await expect(firstCheckbox).toBeChecked();
  await bill.getByRole("button", { name: "批量复制" }).click();
  await expect(bill.getByText(/共 3 项/u)).toBeVisible();

  await bill.getByRole("button", { name: "第 3 行 名称", exact: true }).click();
  const thirdName = bill.getByRole("textbox", { name: "第 3 行 名称", exact: true });
  await thirdName.fill("水泥");
  await thirdName.press("Tab");
  await bill.getByRole("textbox", { name: "第 3 行 规格型号", exact: true }).press("Escape");
  const handles = bill.getByTitle("拖动调整顺序");
  await handles.nth(2).dragTo(handles.first(), { targetPosition: { x: 4, y: 1 } });
  await expect(bill.getByRole("button", { name: "第 1 行 名称", exact: true })).toHaveText("水泥");
});

test("合同主管编辑条款、预览未发布样张、发布并恢复内置模板", async ({ page }) => {
  const defaultContent: ContractRichTemplateContent = {
    title: "材料采购合同", introduction: "双方协商一致。", clauses: [["验收条款", "按供货清单验收。"]], signatureNote: "双方盖章。"
  };
  let content = defaultContent;
  let revision = 0;
  let customized = false;
  let previewed = false;
  const definition = () => ({ key: "material_purchase", builtInTitle: "材料采购合同", content, revision, customized });
  await page.route("**/api/**", route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const reply = (json: unknown) => route.fulfill({ json });
    if (path === "/api/auth/login") return reply({
      user: { id: "contract-director", name: "合同主管", roleKeys: ["contract_director"], globalRoleKeys: ["contract_director"], mustChangePassword: false },
      tokens: { accessToken: "synthetic", refreshToken: "synthetic", expiresIn: 900 }
    });
    if (path === "/api/me/work-items") return reply({ visibleProjectCount: 1, queues: { pending: [], blocked: [], started: [] },
      approvalCenter: { pendingApproval: [], startedByMe: [], handledByMe: [], delegatedToMe: [], overdueReminder: [] } });
    if (path === "/api/contract-rich-templates") {
      return reply(new URL(request.url()).searchParams.get("capability") === "edit" ? { canEdit: true } : [definition()]);
    }
    if (path === "/api/contract-rich-templates/material_purchase/preview-pdf") {
      expect(request.postDataJSON().content.clauses).toEqual([["验收条款", "现场复核规格和数量后验收。"]]);
      expect(customized).toBe(false);
      previewed = true;
      return route.fulfill({ body: samplePdf("Material template sample"), contentType: "application/pdf" });
    }
    if (path === "/api/contract-rich-templates/material_purchase" && request.method() === "PUT") {
      const payload = request.postDataJSON();
      expect(payload.expectedRevision).toBe(0);
      expect(payload.content.clauses).toEqual([["验收条款", "现场复核规格和数量后验收。"]]);
      content = payload.content;
      revision++;
      customized = true;
      return reply(definition());
    }
    if (path === "/api/contract-rich-templates/material_purchase/reset") {
      expect(request.postDataJSON()).toEqual({ expectedRevision: 1 });
      content = defaultContent;
      revision++;
      customized = false;
      return reply(definition());
    }
    return reply([]);
  });
  await page.goto("/login");
  await login(page, "/合同模板库");
  const studio = page.getByRole("region", { name: "合同正文模板工作室" });
  const clause = studio.getByRole("textbox", { name: /^条款内容/u });
  await clause.fill("现场复核规格和数量后验收。");
  await studio.getByRole("button", { name: "实时预览样稿 A4 PDF", exact: true }).click();
  const frame = page.locator('iframe[title="合同正文样张 PDF"]');
  await expect(frame).toHaveAttribute("src", /^blob:/u);
  await page.locator(".t-dialog").filter({ has: frame }).locator(".t-dialog__close").click();
  expect(previewed).toBe(true);
  await studio.getByRole("button", { name: "保存并发布", exact: true }).click();
  await page.getByRole("button", { name: "确认发布", exact: true }).click();
  await expect(page.getByText("已发布自定义版本", { exact: true })).toBeVisible();
  await studio.getByRole("button", { name: "重置为默认模板", exact: true }).click();
  await page.getByRole("button", { name: "确认恢复", exact: true }).click();
  await expect(clause).toHaveValue("按供货清单验收。");
  expect(revision).toBe(2);
});

test("合同变更草稿在工作台自动推荐补充协议并导出 PDF", async ({ page }) => {
  await mountLifecycleApi(page, "change");
  await page.goto("/login");
  await login(page, `/合同工作台/${contractId}?versionId=${versionId}`);
  await page.getByRole("button", { name: /生成和编辑正文/u }).click();
  const editor = page.getByRole("region", { name: "合同正文", exact: true });
  await expect(editor.getByRole("textbox", { name: "请选择" })).toHaveValue("合同补充协议");
  await editor.getByRole("button", { name: "一键生成正文", exact: true }).click();
  await expect(editor.getByText("正文已保存", { exact: true })).toBeVisible();
  const downloading = page.waitForEvent("download");
  await editor.getByRole("button", { name: "生成并下载合同正文 PDF", exact: true }).click();
  expect(await readFile((await (await downloading).path())!)).toEqual(bodyPdf);
});
