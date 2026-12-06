import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api-fetch", () => ({ apiFetch: vi.fn() }));
import { apiFetch } from "./api-fetch";
import {
  fetchGlobalInvoiceCapabilities,
  fetchGlobalInvoiceEvidenceRepairImpacts,
  fetchGlobalInvoices
} from "./global-invoice.api";

const mockApiFetch = vi.mocked(apiFetch);
const response = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });

describe("global invoice historical read API", () => {
  beforeEach(() => { mockApiFetch.mockReset(); });

  it("loads historical global invoice read endpoints without retired write mutations", async () => {
    mockApiFetch
      .mockResolvedValueOnce(response({ create: false, correct: false }))
      .mockResolvedValueOnce(response([]))
      .mockResolvedValueOnce(response([]));

    await fetchGlobalInvoiceCapabilities();
    await fetchGlobalInvoices();
    await fetchGlobalInvoiceEvidenceRepairImpacts();

    expect(mockApiFetch).toHaveBeenNthCalledWith(1, "/global-invoices/capabilities");
    expect(mockApiFetch).toHaveBeenNthCalledWith(2, "/global-invoices");
    expect(mockApiFetch).toHaveBeenNthCalledWith(3, "/invoice-evidence-repair-impacts");
  });
});
