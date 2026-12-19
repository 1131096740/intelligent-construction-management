import { BadRequestException, ForbiddenException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { FileController } from "./file.controller";
import { FileService } from "./file.service";

describe("Private file defensive boundaries", () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([null, { isActive: false }, { isActive: true, mustChangePassword: true }])(
    "rechecks account eligibility before reading a private file (%j)", async (actor) => {
      const tx = {
        user: { findUnique: jest.fn().mockResolvedValue(actor) },
        fileObject: { findUnique: jest.fn().mockResolvedValue({ id: "file-one", storageStatus: "active" }) }
      };
      const audit = { record: jest.fn() };
      const service = new FileService({
        $transaction: (run: (client: typeof tx) => unknown) => run(tx)
      } as never, audit as never, {} as never);
      const internals = service as unknown as {
        verifyDownloadToken: () => boolean;
        assertCanDownloadFileObject: () => Promise<undefined>;
        archiveDownloadGeneration: () => Promise<null>;
        readVerifiedFileBuffer: () => Promise<Buffer>;
      };
      jest.spyOn(internals, "verifyDownloadToken").mockReturnValue(true);
      jest.spyOn(internals, "assertCanDownloadFileObject").mockResolvedValue(undefined);
      jest.spyOn(internals, "archiveDownloadGeneration").mockResolvedValue(null);
      const read = jest.spyOn(internals, "readVerifiedFileBuffer").mockResolvedValue(Buffer.alloc(0));

      await expect(service.readPrivateFile("file-one", {
        actorUserId: "user-one", expiresAt: new Date(Date.now() + 60_000).toISOString(),
        downloadReason: "",
        token: ""
      })).rejects.toBeInstanceOf(ForbiddenException);
      expect(read).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.download" }));
      expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.access.denied" }));
    }
  );

  it("serves a ticketed PDF with private response headers and an encoded attachment name", async () => {
    const response = { set: jest.fn() };
    const controller = new FileController({
      readPrivateFile: jest.fn().mockResolvedValue({
        file: { mimeType: "application/pdf", originalName: "工程('一').pdf" },
        buffer: Buffer.from("document"), accessMode: "preview"
      })
    } as never);
    await controller.download("file-one", "user-one", "", "", "preview", "", response);
    expect(response.set).toHaveBeenCalledWith(expect.objectContaining({
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline; filename*=UTF-8''%E5%B7%A5%E7%A8%8B%28%27%E4%B8%80%27%29.pdf"
    }));
  });

  it("serves a private ZIP with download response headers", async () => {
    const response = { set: jest.fn() };
    const controller = new FileController({
      createDownloadPackage: jest.fn().mockResolvedValue({ fileName: "资料.zip", buffer: Buffer.from("zip") })
    } as never);
    await controller.downloadPackage({ id: "user-one" } as never, { fileIds: ["file-one"] }, response);
    expect(response.set).toHaveBeenCalledWith(expect.objectContaining({
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "attachment; filename*=UTF-8''%E8%B5%84%E6%96%99.zip"
    }));
  });

  it.each(["SettlementRecoveryEntry", "SettlementLineAttachment"])(
    "rejects an owned file already bound to another record through %s", async (table) => {
      const fileId = "file-one";
      const column = table === "SettlementRecoveryEntry" ? "evidenceFileId" : "fileId";
      const tx = {
        $queryRaw: jest.fn()
          .mockResolvedValueOnce([{ id: fileId }])
          .mockResolvedValueOnce([{ state: "absent" }])
          .mockImplementationOnce(async (query: Prisma.Sql) => [{
            referenced: query.sql.includes(`FROM "${table}" WHERE "${column}" = ?`) &&
              query.values.includes(fileId)
          }]),
        fileObject: { findUnique: jest.fn().mockResolvedValue({
          id: fileId, uploadedByUserId: "user-one", storageStatus: "active"
        }) }
      };
      const service = new FileService({} as never, {} as never, {} as never);

      await expect(service.assertCanAttachUnlinkedFile(tx as never, fileId, "user-one"))
        .rejects.toBeInstanceOf(BadRequestException);
      expect(tx.$queryRaw.mock.calls[0][0].sql).toContain("FOR UPDATE");
    }
  );
});
