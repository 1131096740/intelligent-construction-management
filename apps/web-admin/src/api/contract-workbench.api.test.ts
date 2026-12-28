import { createStoreRegistry, setActiveStoreRegistry } from "../stores/reactive-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  abandonContractDraft,
  cloneLayoutTemplateVersion,
  createBusinessPartyVersion,
  createLayoutTemplate,
  deletePristineContractDraft,
  fetchContractDraftWorkbench,
  getBusinessParty,
  getBusinessPartyCreateCapability,
  getContractTemplate,
  getLayoutTemplate,
  getLatestLayoutTemplatePreview,
  inspectLayoutTemplateVersion,
  listBusinessParties,
  listContractNumberRules,
  listPublishedContractTemplates,
  listPublishedStandardClauses,
  type PublishedStandardClause,
  publishLayoutTemplateVersion,
  queueLayoutTemplatePreview,
  stopLayoutTemplateVersion,
  submitLayoutTemplateVersion,
  updateLayoutTemplateVersion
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

  it("listContractNumberRules – GET /contract-number-rules", async () => {
    mockApiFetch.mockReturnValue(makeOkJson([]));

    await listContractNumberRules();

    expect(mockApiFetch).toHaveBeenCalledWith("/contract-number-rules", undefined);
  });

  it("listPublishedContractTemplates – GET /contract-templates?contractTypeKey=material_purchase", async () => {
    const templates = [
      {
        id: "template-1",
        name: "材料采购模板",
        status: "published",
        contractTypeKey: "material_purchase",
        versionId: "version-2",
        versionNo: 2,
        usagePreview: {
          fields: [],
          bills: [],
          clauses: [],
          attachments: [],
          validations: []
        }
      }
    ];
    mockApiFetch.mockReturnValue(makeOkJson(templates));

    await expect(listPublishedContractTemplates("material_purchase")).resolves.toEqual(templates);

    expect(mockApiFetch).toHaveBeenCalledWith(
      "/contract-templates?contractTypeKey=material_purchase", undefined
    );
  });

  it("reads contract template detail and history", async () => {
    mockApiFetch.mockImplementation(() => makeOkJson({ id: "template-version-1" }));

    await getContractTemplate("template-1");
    await getContractTemplate("template-1", true);

    expect(mockApiFetch.mock.calls.map((call) => call[0])).toEqual([
      "/contract-templates/template-1",
      "/contract-templates/template-1?includeHistory=true"
    ]);
  });

  it("layout template version wrappers use existing endpoints", async () => {
    mockApiFetch.mockImplementation(() => makeOkJson({ id: "layout-version-1" }));

    await createLayoutTemplate({
      name: "合同标准版式",
      contractTypeKey: "material_purchase",
      docxFileId: "file-1",
      placeholderSchema: { bills: [] }
    });
    await getLayoutTemplate("layout-template-1");
    await updateLayoutTemplateVersion("layout-version-1", {
      expectedRevision: 2,
      docxFileId: "file-2"
    });
    await inspectLayoutTemplateVersion("layout-version-1");
    await queueLayoutTemplatePreview("layout-version-1", { contract: { name: "样张" } });
    await getLatestLayoutTemplatePreview("layout-version-1");
    await submitLayoutTemplateVersion("layout-version-1");
    await publishLayoutTemplateVersion("layout-version-1", { changeSummary: "发布" });
    await cloneLayoutTemplateVersion("layout-version-1");
    await stopLayoutTemplateVersion("layout-version-1");

    expect(mockApiFetch.mock.calls.map((call) => call[0])).toEqual([
      "/contract-layout-templates",
      "/contract-layout-templates/layout-template-1",
      "/contract-layout-template-versions/layout-version-1",
      "/contract-layout-template-versions/layout-version-1/inspection",
      "/contract-layout-template-versions/layout-version-1/preview-generation",
      "/contract-layout-template-versions/layout-version-1/preview-generation",
      "/contract-layout-template-versions/layout-version-1/submission",
      "/contract-layout-template-versions/layout-version-1/publication",
      "/contract-layout-template-versions/layout-version-1/clone",
      "/contract-layout-template-versions/layout-version-1/stop"
    ]);
    expect((mockApiFetch.mock.calls[2][1] as RequestInit).method).toBe("PATCH");
    expect((mockApiFetch.mock.calls[5][1] as RequestInit | undefined)?.method).toBeUndefined();
  });

  it("reads layout history", async () => {
    mockApiFetch.mockImplementation(() => makeOkJson({ id: "layout-version-1" }));

    await getLayoutTemplate("layout-template-1", true);

    expect(mockApiFetch).toHaveBeenNthCalledWith(
      1,
      "/contract-layout-templates/layout-template-1?includeHistory=true", undefined
    );
  });

  it("listPublishedStandardClauses – GET /standard-clauses?category=payment", async () => {
    mockApiFetch.mockReturnValue(
      makeOkJson([
        {
          standardClauseVersionId: "clause-version-2",
          versionId: "clause-version-2",
          versionNo: 2,
          title: "付款条款",
          content: { text: "结算确认后付款。" },
          clauseId: "clause-1",
          code: "CLS-PAY",
          name: "付款标准条款",
          category: "payment"
        }
      ] satisfies PublishedStandardClause[])
    );

    const result = await listPublishedStandardClauses("payment");

    expect(mockApiFetch).toHaveBeenCalledWith("/standard-clauses?category=payment", undefined);
    expect(result[0].standardClauseVersionId).toBe("clause-version-2");
    expect(result[0].content).toEqual({ text: "结算确认后付款。" });
  });
});
