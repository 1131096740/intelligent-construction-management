import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  batchMergeApprovalDocuments,
  downloadRetainedApprovalDocument,
  previewApprovalDocument,
  type ApprovalDocumentItem
} from "../../api/approval-forms.api";
import { downloadApprovalForm } from "../../api/core-flow-read.api";
import { buildVisibleApprovalDocTypeOptions } from "./approval-documents.config";

const runtime = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("../../api/api-fetch", () => ({ apiFetch: runtime.fetch }));

const item: ApprovalDocumentItem = {
  id: "round-1", businessType: "settlement", businessId: "s1", title: "结算单",
  code: "JS-01", approvedAt: "2026-12-04T00:00:00Z", available: true, unavailableReason: null
};

describe("retained approval PDF delivery", () => {
  beforeEach(() => { vi.resetAllMocks(); });

  it("reads the exact round as PDF without opening a download", async () => {
    runtime.fetch.mockResolvedValue(new Response("%PDF-1.7", { headers: { "Content-Type": "application/pdf" } }));
    const signal = new AbortController().signal;
    expect(await (await previewApprovalDocument(item, signal)).text()).toBe("%PDF-1.7");
    expect(runtime.fetch).toHaveBeenCalledWith(
      "/approval-forms/settlement/s1/preview?expectedApprovalInstanceId=round-1", { signal, cache: "no-store" }
    );
  });

  it("downloads the exact round without a confirmation payload", async () => {
    runtime.fetch.mockResolvedValue(new Response("%PDF-1.7", {
      headers: { "Content-Disposition": "attachment; filename*=UTF-8''JS-01.pdf" }
    }));
    const result = await downloadRetainedApprovalDocument(item);
    expect(runtime.fetch).toHaveBeenCalledWith(
      "/approval-forms/settlement/s1/retained-download?expectedApprovalInstanceId=round-1",
      { method: "POST", cache: "no-store" }
    );
    expect(result.fileName).toBe("JS-01.pdf");
    expect(await result.blob.text()).toBe("%PDF-1.7");
  });

  it("does not save a response denied by the server", async () => {
    runtime.fetch.mockResolvedValue(new Response(null, { status: 403 }));
    await expect(downloadRetainedApprovalDocument(item)).rejects.toThrow(
      "当前账号暂无该项目或当前审批环节的处理权限。"
    );
  });

  it("previews business approval document inline without requiring a password or triggering save", async () => {
    runtime.fetch.mockResolvedValue(new Response("%PDF-1.7", { headers: { "Content-Type": "application/pdf" } }));
    const signal = new AbortController().signal;
    const { blob } = await downloadApprovalForm(
      "payment_request",
      "pay-1",
      { disposition: "inline", expectedApprovalInstanceId: "round-2" },
      { save: false, signal }
    );
    expect(await blob.text()).toBe("%PDF-1.7");
    expect(runtime.fetch).toHaveBeenCalledWith(
      "/approval-forms/payment_request/pay-1/download",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ disposition: "inline", expectedApprovalInstanceId: "round-2" }),
        signal,
        cache: "no-store"
      })
    );
  });

  it("batch-merges selected retained approval documents into one printable PDF", async () => {
    runtime.fetch.mockResolvedValue(new Response("%PDF-1.7-merged", {
      headers: { "Content-Disposition": "attachment; filename*=UTF-8''batch-2.pdf" }
    }));
    const result = await batchMergeApprovalDocuments([
      { businessType: "expense_claim", businessId: "ec-1", expectedApprovalInstanceId: "inst-1" },
      { businessType: "payment_request", businessId: "pay-1", expectedApprovalInstanceId: "inst-2" }
    ]);
    expect(runtime.fetch).toHaveBeenCalledWith(
      "/approval-forms/batch-merge",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store"
      })
    );
    expect(result.fileName).toBe("batch-2.pdf");
    expect(await result.blob.text()).toBe("%PDF-1.7-merged");
  });

  it("lazy-loads ApprovalDocumentPreview and avoids N-way capability fanout on batch merge", () => {
    const pageSource = readFileSync(
      fileURLToPath(new URL("./ApprovalDocumentsPage.vue", import.meta.url)),
      "utf8"
    );
    expect(pageSource).toContain('defineAsyncComponent(() => import("./ApprovalDocumentPreview.vue"))');
    expect(pageSource).not.toContain('import ApprovalDocumentPreview from "./ApprovalDocumentPreview.vue"');
    expect(pageSource).not.toContain("rest.map(");
  });

  it("exposes direct original-document navigation, applicant/handler columns, and prevents multiline button clipping", () => {
    const pageSource = readFileSync(
      fileURLToPath(new URL("./ApprovalDocumentsPage.vue", import.meta.url)),
      "utf8"
    );
    const notionBillSource = readFileSync(
      fileURLToPath(new URL("../contracts/workbench/NotionBillTable.vue", import.meta.url)),
      "utf8"
    );
    const layoutCssSource = readFileSync(
      fileURLToPath(new URL("../../app/business-layout.css", import.meta.url)),
      "utf8"
    );
    expect(pageSource).toContain("查看原单");
    expect(pageSource).toContain("row.targetPath");
    expect(pageSource).toContain("提交人 / 经办人");
    expect(pageSource).toContain("全部提交人");
    expect(pageSource).toContain("height: auto;");
    expect(pageSource).not.toContain(".document-table :deep(td) { height: 56px; }");
    expect(notionBillSource).toMatch(/\.cell-button\s*\{[^}]*height:\s*auto/);
    expect(layoutCssSource).toMatch(/\.t-button\s*\{\s*height:\s*auto;/);
  });

  it("integrates JgLedgerTable + useTablePreferences without project or code ellipsis truncation", () => {
    const pageSource = readFileSync(
      fileURLToPath(new URL("./ApprovalDocumentsPage.vue", import.meta.url)),
      "utf8"
    );
    expect(pageSource).toContain("<JgLedgerTable");
    expect(pageSource).toContain("useTablePreferences");
    expect(pageSource).toContain('pageId: "approval-documents"');
    expect(pageSource).not.toContain("ellipsis: true");
    expect(pageSource).not.toContain("document-code-ellipsis");
    expect(pageSource).toContain("sortable: true");
  });

  it("filters document type dropdown by role access and provides descriptive empty state with date range aria-label", () => {
    const empTypes = buildVisibleApprovalDocTypeOptions(["employee"], ["employee"]);
    expect(empTypes.map((o) => o.value)).toEqual([
      "expense_claim",
      "spot_procurement_version",
      "spot_procurement_payment"
    ]);
    expect(empTypes.some((o) => o.value === "contract_version" || o.value === "settlement")).toBe(false);

    const chairTypes = buildVisibleApprovalDocTypeOptions(["chairman"], ["chairman"]);
    expect(chairTypes.map((o) => o.value)).toContain("contract_version");
    expect(chairTypes.map((o) => o.value)).toContain("settlement");
    expect(chairTypes.map((o) => o.value)).toContain("payment_request");
    expect(chairTypes.map((o) => o.value)).toContain("expense_claim");

    const pageSource = readFileSync(
      fileURLToPath(new URL("./ApprovalDocumentsPage.vue", import.meta.url)),
      "utf8"
    );
    expect(pageSource).toContain("buildVisibleApprovalDocTypeOptions");
    expect(pageSource).toContain('aria-label="按审批完成日期筛选"');
    expect(pageSource).toContain("会自动归集至此供预览、打印和下载 PDF");
  });
});
