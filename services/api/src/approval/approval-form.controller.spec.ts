import { ApprovalFormController } from "./approval-form.controller";

describe("ApprovalFormController.list query wiring", () => {
  it("preserves the 2-argument call when no filter query params are passed", async () => {
    const approvalForms = {
      listForDownload: jest.fn().mockResolvedValue({ items: [], nextCursor: null })
    };
    const controller = new ApprovalFormController(approvalForms as never);

    await controller.list({ id: "user-1" } as never, "cursor-1");

    expect(approvalForms.listForDownload).toHaveBeenCalledWith("user-1", "cursor-1");
  });

  it("forwards cursor and all 6 filter params to approvalForms.listForDownload", async () => {
    const approvalForms = {
      listForDownload: jest.fn().mockResolvedValue({ items: [], nextCursor: null })
    };
    const controller = new ApprovalFormController(approvalForms as never);

    await controller.list(
      { id: "user-1" } as never,
      "cursor-9",
      " 钢材 ",
      "contract_version",
      "proj-1",
      "张三",
      "2026-07-01",
      "2026-07-31"
    );

    expect(approvalForms.listForDownload).toHaveBeenCalledWith("user-1", "cursor-9", {
      keyword: " 钢材 ",
      docType: "contract_version",
      projectId: "proj-1",
      applicant: "张三",
      dateFrom: "2026-07-01",
      dateTo: "2026-07-31"
    });
  });
});
