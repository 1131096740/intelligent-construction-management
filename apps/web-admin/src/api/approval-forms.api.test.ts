import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listApprovalDocuments } from "./approval-forms.api";

describe("approval-forms.api server filter query passthrough", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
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
});
