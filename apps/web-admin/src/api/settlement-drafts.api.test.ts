import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchSettlementDraftRecord,
  listSettlementDraftLineAttachments,
  listSettlementDraftRecords
} from "./settlement-drafts.api";

vi.mock("./api-fetch", () => ({ apiFetch: vi.fn() }));

import { apiFetch } from "./api-fetch";

const mockApiFetch = vi.mocked(apiFetch);

describe("settlement drafts API (retained read-only history endpoints)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reads historical draft lists, details, and attachments", async () => {
    mockApiFetch
      .mockResolvedValueOnce(new Response(JSON.stringify([]), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "draft-1", revision: 2 }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify([]), { status: 200 }));

    await listSettlementDraftRecords("project/1");
    await fetchSettlementDraftRecord("project/1", "draft/1");
    await listSettlementDraftLineAttachments("project/1", "draft/1");

    expect(mockApiFetch).toHaveBeenNthCalledWith(1, "/projects/project%2F1/settlement-drafts", { method: "GET" });
    expect(mockApiFetch).toHaveBeenNthCalledWith(2, "/projects/project%2F1/settlement-drafts/draft%2F1", { method: "GET" });
    expect(mockApiFetch).toHaveBeenNthCalledWith(3, "/projects/project%2F1/settlement-drafts/draft%2F1/line-attachments", { method: "GET" });
  });
});
