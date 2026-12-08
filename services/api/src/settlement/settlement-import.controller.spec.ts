import "reflect-metadata";
import { SettlementImportController } from "./settlement-import.controller";

describe("SettlementImportController", () => {
  it("permanently removes retired import preview and apply write handlers", () => {
    expect(SettlementImportController.prototype).not.toHaveProperty("preview");
    expect(SettlementImportController.prototype).not.toHaveProperty("apply");
  });

  it("uses the business filename returned by the service for download headers", async () => {
    const buffer = Buffer.from("xlsx");
    const exportTemplate = jest.fn().mockResolvedValue({
      buffer,
      fileName: "本期结算导入模板.xlsx"
    });
    const controller = new SettlementImportController({ exportTemplate } as never);
    const set = jest.fn();

    await controller.downloadTemplate(
      "version-1",
      { id: "user-1" } as never,
      { set }
    );

    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        "Content-Disposition": expect.stringContaining(
          "filename*=UTF-8''%E6%9C%AC%E6%9C%9F%E7%BB%93%E7%AE%97%E5%AF%BC%E5%85%A5%E6%A8%A1%E6%9D%BF.xlsx"
        )
      })
    );
    expect(JSON.stringify(set.mock.calls)).not.toContain("version-1");
  });
});
