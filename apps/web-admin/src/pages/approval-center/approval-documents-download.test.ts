import { beforeEach, describe, expect, it, vi } from "vitest";
import { downloadRetainedApprovalDocument, previewApprovalDocument, type ApprovalDocumentItem } from "../../api/approval-forms.api";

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
    await expect(downloadRetainedApprovalDocument(item)).rejects.toThrow("审批单下载失败");
  });
});
