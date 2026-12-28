import { createStoreRegistry, setActiveStoreRegistry } from "../stores/reactive-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  abandonContractDraft,
  createBusinessPartyVersion,
  deletePristineContractDraft,
  fetchContractDraftWorkbench,
  getBusinessParty,
  getBusinessPartyCreateCapability,
  listBusinessParties
} from "./contract-workbench.api";

vi.mock("./api-fetch", () => ({
  apiFetch: vi.fn()
}));

import { apiFetch } from "./api-fetch";
const mockApiFetch = vi.mocked(apiFetch);

function makeOkJson(data: unknown) {
  return Promise.resolve(
    new Response(JSON.stringify(data), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    })
  );
}

describe("contract workbench API client", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("preserves the stable historical-takeover routing code on a workbench read failure", async () => {
    mockApiFetch.mockResolvedValue(new Response(JSON.stringify({
      statusCode: 400,
      code: "HISTORICAL_TAKEOVER_WORKBENCH_REQUIRED",
      message: "历史接管草稿必须在历史接管工作台办理",
      projectId: "project-2",
      takeoverId: "takeover-1"
    }), {
      status: 400,
      headers: { "Content-Type": "application/json" }
    }));

    await expect(fetchContractDraftWorkbench("version-takeover")).rejects.toMatchObject({
      code: "HISTORICAL_TAKEOVER_WORKBENCH_REQUIRED",
      projectId: "project-2",
      takeoverId: "takeover-1",
      message: expect.stringContaining("历史接管草稿必须在历史接管工作台办理")
    });
  });

  it("uses the exact version-scoped draft workbench read and pristine deletion routes", async () => {
    mockApiFetch.mockImplementation(() => makeOkJson({
      contractVersionId: "version/1",
      draftRevision: 4
    }));

    await fetchContractDraftWorkbench("version/1");
    await deletePristineContractDraft("version/1", 4, {
      currentPassword: "current-password"
    });

    expect(mockApiFetch).toHaveBeenNthCalledWith(
      1,
      "/contract-drafts/version%2F1/workbench",
      { headers: { "x-contract-numeric-protocol": "2" } }
    );
    expect(mockApiFetch).toHaveBeenNthCalledWith(
      2,
      "/contract-drafts/version%2F1",
      expect.objectContaining({
        method: "DELETE",
        body: JSON.stringify({
          expectedRevision: 4,
          currentPassword: "current-password"
        })
      })
    );
  });

  it("abandons the exact encoded contract version with revision, action and reason", async () => {
    mockApiFetch.mockReturnValue(makeOkJson({ status: "abandoned" }));

    await abandonContractDraft("version/1", {
      expectedRevision: 7,
      action: "abandon_application",
      reason: "不再继续签订"
    });

    expect(mockApiFetch).toHaveBeenCalledWith("/contracts/version%2F1/abandonment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        expectedRevision: 7,
        action: "abandon_application",
        reason: "不再继续签订"
      })
    });
  });

  it("preserves the Chinese contract abandonment failure", async () => {
    mockApiFetch.mockResolvedValue(
      new Response(JSON.stringify({ message: "合同草稿已被更新，请刷新后再处理" }), {
        status: 409,
        headers: { "Content-Type": "application/json" }
      })
    );

    await expect(abandonContractDraft("version-1", {
      expectedRevision: 6,
      action: "abandon_application"
    })).rejects.toThrow("合同草稿已被更新，请刷新后再处理");
  });

  it("maps backend project-role errors before the workbench page displays them", async () => {
    mockApiFetch.mockReturnValue(
      Promise.resolve(
        new Response(JSON.stringify({ message: "Missing required project role" }), {
          status: 403,
          headers: { "Content-Type": "application/json" }
        })
      )
    );

    await expect(fetchContractDraftWorkbench("version-1")).rejects.toThrow(
      "当前账号暂无该项目或当前审批环节的处理权限。"
    );
  });

  it("listBusinessParties – GET /business-parties?query=云南", async () => {
    mockApiFetch.mockReturnValue(makeOkJson([]));

    await listBusinessParties("云南");

    expect(mockApiFetch).toHaveBeenCalledWith("/business-parties?query=%E4%BA%91%E5%8D%97", undefined);
  });

  it("getBusinessPartyCreateCapability – GET /business-parties/create-capability", async () => {
    mockApiFetch.mockReturnValue(makeOkJson({ availableActions: ["business_party.create"] }));

    await getBusinessPartyCreateCapability();

    expect(mockApiFetch).toHaveBeenCalledWith(
      "/business-parties/create-capability",
      { retryUnauthorized: false }
    );
  });

  it("getBusinessParty – GET /business-parties/:partyId", async () => {
    mockApiFetch.mockReturnValue(makeOkJson({ party: { id: "party-1" }, versions: [] }));

    await getBusinessParty("party-1");

    expect(mockApiFetch).toHaveBeenCalledWith("/business-parties/party-1", undefined);
  });

  it("createBusinessPartyVersion – POST /business-parties/:partyId/versions", async () => {
    mockApiFetch.mockReturnValue(makeOkJson({ id: "party-version-2" }));

    await createBusinessPartyVersion("party-1", {
      name: "云南示例供应商有限公司",
      unifiedSocialCreditCode: "91530000EXAMPLE01",
      attachments: [], expectedVersionNo: 1
    });

    expect(mockApiFetch).toHaveBeenCalledWith("/business-parties/party-1/versions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "云南示例供应商有限公司",
        unifiedSocialCreditCode: "91530000EXAMPLE01",
        attachments: [], expectedVersionNo: 1
      })
    });
  });
});
