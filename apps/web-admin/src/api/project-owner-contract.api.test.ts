import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  abandonProjectOwnerContract,
  abandonProjectOwnerContractSupplement,
  resubmitProjectOwnerContract,
  resubmitProjectOwnerContractSupplement,
  updateProjectOwnerContractDraft,
  updateProjectOwnerContractSupplementDraft,
  withdrawProjectOwnerContract,
  withdrawProjectOwnerContractSupplement
} from "./project-owner-contract.api";

const apiFetchMock = vi.fn();

vi.mock("./api-fetch", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args)
}));

function okJson(data: unknown) {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { "Content-Type": "application/json" }
  });
}

describe("project-owner-contract.api Wave 3 withdraw/draft/resubmit/abandon", () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
  });

  it("calls withdraw, draft update, resubmit, and abandon endpoints for owner contracts", async () => {
    apiFetchMock.mockResolvedValueOnce(okJson({ id: "oc-1", status: "draft" }));
    const withdrawn = await withdrawProjectOwnerContract("proj-1", "oc-1", "需改金额");
    expect(withdrawn.status).toBe("draft");
    expect(apiFetchMock).toHaveBeenLastCalledWith(
      "/projects/proj-1/owner-contracts/oc-1/withdraw",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ reason: "需改金额" })
      })
    );

    apiFetchMock.mockResolvedValueOnce(okJson({ id: "oc-1", status: "draft" }));
    await withdrawProjectOwnerContract("proj-1", "oc-1");
    expect(apiFetchMock).toHaveBeenLastCalledWith(
      "/projects/proj-1/owner-contracts/oc-1/withdraw",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({})
      })
    );

    apiFetchMock.mockResolvedValueOnce(okJson({ id: "oc-1", status: "draft", contractName: "修订版" }));
    const edited = await updateProjectOwnerContractDraft("proj-1", "oc-1", {
      contractName: "修订版",
      amountCents: "120000000",
      fileId: "file-new"
    });
    expect(edited.contractName).toBe("修订版");
    expect(apiFetchMock).toHaveBeenLastCalledWith(
      "/projects/proj-1/owner-contracts/oc-1/draft",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({
          contractName: "修订版",
          amountCents: "120000000",
          fileId: "file-new"
        })
      })
    );

    apiFetchMock.mockResolvedValueOnce(okJson({ id: "oc-1", status: "pending_confirm" }));
    const resubmitted = await resubmitProjectOwnerContract("proj-1", "oc-1", {
      contractName: "最终版"
    });
    expect(resubmitted.status).toBe("pending_confirm");
    expect(apiFetchMock).toHaveBeenLastCalledWith(
      "/projects/proj-1/owner-contracts/oc-1/resubmit",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ contractName: "最终版" })
      })
    );

    apiFetchMock.mockResolvedValueOnce(okJson({ id: "oc-1", status: "abandoned" }));
    const abandoned = await abandonProjectOwnerContract("proj-1", "oc-1", "不再提交");
    expect(abandoned.status).toBe("abandoned");
    expect(apiFetchMock).toHaveBeenLastCalledWith(
      "/projects/proj-1/owner-contracts/oc-1/abandon",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ reason: "不再提交" })
      })
    );
  });

  it("calls withdraw, draft update, resubmit, and abandon endpoints for owner contract supplements", async () => {
    apiFetchMock.mockResolvedValueOnce(okJson({ id: "s-1", status: "draft" }));
    await withdrawProjectOwnerContractSupplement("proj-1", "oc-1", "s-1");
    expect(apiFetchMock).toHaveBeenLastCalledWith(
      "/projects/proj-1/owner-contracts/oc-1/supplements/s-1/withdraw",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({})
      })
    );

    apiFetchMock.mockResolvedValueOnce(okJson({ id: "s-1", status: "draft" }));
    await updateProjectOwnerContractSupplementDraft("proj-1", "oc-1", "s-1", {
      supplementName: "补充协议修订版",
      changeDirection: "increase",
      amountDeltaCents: "500000"
    });
    expect(apiFetchMock).toHaveBeenLastCalledWith(
      "/projects/proj-1/owner-contracts/oc-1/supplements/s-1/draft",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({
          supplementName: "补充协议修订版",
          changeDirection: "increase",
          amountDeltaCents: "500000"
        })
      })
    );

    apiFetchMock.mockResolvedValueOnce(okJson({ id: "s-1", status: "pending_confirm" }));
    await resubmitProjectOwnerContractSupplement("proj-1", "oc-1", "s-1", {});
    expect(apiFetchMock).toHaveBeenLastCalledWith(
      "/projects/proj-1/owner-contracts/oc-1/supplements/s-1/resubmit",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({})
      })
    );

    apiFetchMock.mockResolvedValueOnce(okJson({ id: "s-1", status: "abandoned" }));
    await abandonProjectOwnerContractSupplement("proj-1", "oc-1", "s-1", "作罢");
    expect(apiFetchMock).toHaveBeenLastCalledWith(
      "/projects/proj-1/owner-contracts/oc-1/supplements/s-1/abandon",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ reason: "作罢" })
      })
    );
  });
});
