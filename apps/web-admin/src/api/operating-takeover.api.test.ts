import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  activateOperatingTakeover,
  addOperatingTakeoverAttachmentGroup,
  confirmOperatingTakeover,
  fetchOperatingTakeoverBatches,
  fetchOperatingTakeoverDetail,
  precheckOperatingTakeover,
  precheckOperatingTakeoverXlsx,
  updateOperatingTakeoverRow,
  uploadOperatingTakeoverSourceFile
} from "./operating-takeover.api";

const mockApiFetch = vi.fn();
vi.mock("./api-fetch", () => ({ apiFetch: (...args: unknown[]) => mockApiFetch(...args) }));

describe("operating takeover api", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    mockApiFetch.mockImplementation(async () => new Response(JSON.stringify({}), { status: 200 }));
  });

  it("keeps precheck, batch, confirmation and activation project-scoped", async () => {
    await precheckOperatingTakeover("project/1", { rows: [] });
    await fetchOperatingTakeoverBatches("project/1");
    await confirmOperatingTakeover("project/1", "batch/1", {
      profession: "finance",
      expectedRevision: 1,
      idempotencyKey: "00000000-0000-4000-8000-000000000001"
    });
    await activateOperatingTakeover("project/1", "batch/1", "00000000-0000-4000-8000-000000000002");

    expect(mockApiFetch.mock.calls.map(([path]) => path)).toEqual([
      "/projects/project%2F1/operating-takeovers/precheck",
      "/projects/project%2F1/operating-takeovers",
      "/projects/project%2F1/operating-takeovers/batch%2F1/confirmations",
      "/projects/project%2F1/operating-takeovers/batch%2F1/activation"
    ]);
    expect(mockApiFetch.mock.calls.map(([, init]) => init?.method ?? "GET")).toEqual([
      "POST", "GET", "POST", "POST"
    ]);
  });

  it("sends Excel precheck as multipart without client-side writes", async () => {
    await precheckOperatingTakeoverXlsx(
      "project/1",
      new File(["xlsx"], "历史接管.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
      "owner_payment"
    );

    const [path, init] = mockApiFetch.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/projects/project%2F1/operating-takeovers/precheck-xlsx?sceneKey=owner_payment");
    expect(init.method).toBe("POST");
    expect(init.body).toBeInstanceOf(FormData);
  });

  it("uploads the original Excel as a project-scoped source file", async () => {
    await uploadOperatingTakeoverSourceFile(
      "project/1",
      new File(["xlsx"], "历史接管.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
    );

    const [path, init] = mockApiFetch.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/projects/project%2F1/operating-takeovers/files");
    expect(init.method).toBe("POST");
    expect(init.body).toBeInstanceOf(FormData);
  });

  it("keeps draft row updates and attachments batch-scoped", async () => {
    await updateOperatingTakeoverRow("project/1", "batch/1", "row/1", {
      expectedRevision: 1,
      values: { businessRef: "历史-001" }
    });
    await addOperatingTakeoverAttachmentGroup("project/1", "batch/1", {
      purpose: "付款凭据",
      fileIds: ["00000000-0000-4000-8000-000000000003"]
    });

    expect(mockApiFetch.mock.calls.map(([path]) => path)).toEqual([
      "/projects/project%2F1/operating-takeovers/batch%2F1/rows/row%2F1",
      "/projects/project%2F1/operating-takeovers/batch%2F1/attachments"
    ]);
    expect(mockApiFetch.mock.calls.map(([, init]) => init?.method)).toEqual(["PATCH", "POST"]);
  });

  it("reads confirmation progress and activation readiness from batch detail", async () => {
    const payload = {
      id: "batch-1",
      projectId: "project/1",
      batchNo: "OT-001",
      sourceFileId: null,
      sourceFileName: null,
      sceneKeys: ["owner_settlement"],
      status: "under_review",
      revision: 2,
      totalRows: 1,
      readyRows: 1,
      blockedRows: 0,
      warningRows: 0,
      createdAt: "2026-12-16T08:00:00.000Z",
      rows: [],
      confirmations: [],
      requiredProfessions: ["contract", "finance"],
      confirmedProfessions: [
        {
          profession: "contract",
          confirmedByUserId: "u-contract",
          confirmedByName: "程全航",
          confirmedAt: "2026-12-16T08:10:00.000Z",
          revision: 1
        }
      ],
      missingProfessions: ["finance"],
      canActivateNow: false,
      activateBlockedReason: "需先完成财务专业确认后才能激活",
      activation: null
    };
    mockApiFetch.mockResolvedValueOnce(new Response(JSON.stringify(payload), { status: 200 }));

    const detail = await fetchOperatingTakeoverDetail("project/1", "batch/1");

    expect(mockApiFetch).toHaveBeenCalledWith("/projects/project%2F1/operating-takeovers/batch%2F1");
    expect(detail.requiredProfessions).toEqual(["contract", "finance"]);
    expect(detail.confirmedProfessions?.[0]?.confirmedByName).toBe("程全航");
    expect(detail.missingProfessions).toEqual(["finance"]);
    expect(detail.canActivateNow).toBe(false);
    expect(detail.activateBlockedReason).toBe("需先完成财务专业确认后才能激活");
  });

  it("includes row validation issue details in thrown errors when row update fails", async () => {
    mockApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          message: "接管行未通过业务校验",
          issues: [{ message: "相对方不能为空" }, { message: "金额格式不正确" }]
        }),
        { status: 400 }
      )
    );

    await expect(
      updateOperatingTakeoverRow("project/1", "batch/1", "row/1", {
        expectedRevision: 1,
        values: {}
      })
    ).rejects.toThrow("接管行未通过业务校验：相对方不能为空；金额格式不正确");
  });
});
