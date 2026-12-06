import { SignedContractSettlementController } from "./signed-contract-settlement.controller";

describe("Signed settlement attachment streaming", () => {
  it("preserves private caching and prevents MIME sniffing", async () => {
    const response = { set: jest.fn() };
    const files = { readSignedSettlementFile: jest.fn().mockResolvedValue({
      mimeType: "application/pdf", originalName: "审核(一).pdf",
      buffer: Buffer.from("signed-settlement"), accessMode: "download"
    }) };
    const controller = new SignedContractSettlementController({} as never, files as never);
    await controller.attachmentDownload(
      "project-one", "settlement-one", "file-one", { id: "actor-one" } as never, {} as never, response
    );
    expect(response.set).toHaveBeenCalledWith(expect.objectContaining({
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "attachment; filename*=UTF-8''%E5%AE%A1%E6%A0%B8%28%E4%B8%80%29.pdf"
    }));
  });
});
