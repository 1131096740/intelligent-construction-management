import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchSettlementTemplateRecommendations,
  getSettlementTemplate,
  listSettlementTemplates
} from "./settlement-template.api";

vi.mock("./api-fetch", () => ({ apiFetch: vi.fn() }));

import { apiFetch } from "./api-fetch";

const mockApiFetch = vi.mocked(apiFetch);

describe("settlement template API (retained read-only endpoints)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reads template lists, details, and contract recommendations", async () => {
    mockApiFetch
      .mockResolvedValueOnce(new Response(JSON.stringify([]), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ template: {}, versions: [] }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ selectionMode: "choice_required", selected: null, choices: [] }),
          { status: 200 }
        )
      );

    await listSettlementTemplates();
    await getSettlementTemplate("template/1", true);
    await fetchSettlementTemplateRecommendations("project/1", "contract/1");

    expect(mockApiFetch).toHaveBeenNthCalledWith(1, "/settlement-templates");
    expect(mockApiFetch).toHaveBeenNthCalledWith(
      2,
      "/settlement-templates/template%2F1?includeHistory=true"
    );
    expect(mockApiFetch).toHaveBeenNthCalledWith(
      3,
      "/settlement-workbench/projects/project%2F1/contract-versions/contract%2F1/template-recommendations"
    );
  });
});
