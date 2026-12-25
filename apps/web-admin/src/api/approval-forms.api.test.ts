import { createStoreRegistry, setActiveStoreRegistry } from "../stores/reactive-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  batchMergeApprovalDocuments,
  downloadRetainedApprovalDocument,
  listApprovalDocuments,
  previewApprovalDocument,
  type ApprovalDocumentItem
} from "./approval-forms.api";

describe("approval-forms.api server filter query passthrough", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("supports legacy cursor string and structured 6-field server filter query", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ items: [], nextCursor: null })
    } as Response);

    await listApprovalDocuments();
    await listApprovalDocuments("cursor-1");
    await listApprovalDocuments({
      cursor: " cursor-2 ",
      keyword: " 钢筋 ",
      docType: "settlement",
      projectId: "proj-1",
      applicant: "张三",
      dateFrom: "2026-01-01",
      dateTo: "2026-12-31"
    });
    await listApprovalDocuments({
      keyword: "   ",
      docType: ""
    });

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "/api/approval-forms",
      "/api/approval-forms?cursor=cursor-1",
      "/api/approval-forms?cursor=cursor-2&keyword=%E9%92%A2%E7%AD%8B&docType=settlement&projectId=proj-1&applicant=%E5%BC%A0%E4%B8%89&dateFrom=2026-01-01&dateTo=2026-12-31",
      "/api/approval-forms"
    ]);
  });

  it("surfaces backend JSON error messages on preview, retained download, and batch merge", async () => {
    const sampleItem: ApprovalDocumentItem = {
      id: "ai-1",
      businessType: "settlement",
      businessId: "set-1",
      title: "测试结算单",
      code: "JS-001",
      approvedAt: "2026-12-20T00:00:00.000Z",
      available: true,
      unavailableReason: null
    };

    const jsonError = (status: number, message: string | string[]) => ({
      ok: false,
      status,
      headers: new Headers(),
      json: async () => ({ message })
    }) as Response;

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonError(403, "当前账号无权预览该结算审批单"))
      .mockResolvedValueOnce(jsonError(403, "当前账号无权下载该付款审批单"))
      .mockResolvedValueOnce(jsonError(403, ["第 1 份单据无权下载", "请确认权限"]));

    await expect(previewApprovalDocument(sampleItem, new AbortController().signal)).rejects.toThrow(
      "当前账号无权预览该结算审批单"
    );
    await expect(downloadRetainedApprovalDocument(sampleItem)).rejects.toThrow(
      "当前账号无权下载该付款审批单"
    );
    await expect(
      batchMergeApprovalDocuments([
        { businessType: "settlement", businessId: "set-1", expectedApprovalInstanceId: "ai-1" }
      ])
    ).rejects.toThrow("第 1 份单据无权下载；请确认权限");
  });

  it("falls back safely when Content-Disposition filename* contains malformed URI encoding", async () => {
    const sampleItem: ApprovalDocumentItem = {
      id: "ai-2",
      businessType: "settlement",
      businessId: "set-2",
      title: "测试结算单",
      code: "JS-002",
      approvedAt: "2026-12-20T00:00:00.000Z",
      available: true,
      unavailableReason: null
    };

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("%PDF-1.4", {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": "attachment; filename*=UTF-8''%E0%A4%A"
        }
      })
    );

    const downloaded = await downloadRetainedApprovalDocument(sampleItem);
    expect(downloaded.fileName).toBe("审批单-JS-002.pdf");
  });
});
