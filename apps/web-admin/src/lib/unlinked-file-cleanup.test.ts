import { beforeEach, describe, expect, it, vi } from "vitest";

const getCapabilityMock = vi.fn();
const deleteFileMock = vi.fn();

vi.mock("../api/private-file.api", () => ({
  getPrivateFileDownloadTicketCapability: (...args: unknown[]) => getCapabilityMock(...args),
  deleteUnlinkedPrivateFile: (...args: unknown[]) => deleteFileMock(...args)
}));

import { discardUnlinkedPrivateFileWithCapability } from "./unlinked-file-cleanup";

describe("discardUnlinkedPrivateFileWithCapability", () => {
  beforeEach(() => {
    getCapabilityMock.mockReset();
    deleteFileMock.mockReset();
  });

  it("checks server capability first and calls DELETE /files/:fileId only when discard_unbound_private_file is granted", async () => {
    getCapabilityMock.mockResolvedValueOnce({
      availableActions: ["create_private_file_download_ticket", "discard_unbound_private_file"],
      action: { key: "create_private_file_download_ticket", enabled: true }
    });
    deleteFileMock.mockResolvedValueOnce({
      id: "file-temp-1",
      storageStatus: "discarded",
      discarded: true
    });

    const result = await discardUnlinkedPrivateFileWithCapability(" file-temp-1 ");
    expect(getCapabilityMock).toHaveBeenCalledWith("file-temp-1");
    expect(deleteFileMock).toHaveBeenCalledWith("file-temp-1");
    expect(result).toEqual({
      id: "file-temp-1",
      storageStatus: "discarded",
      discarded: true
    });
  });

  it("skips DELETE request when file is already bound or lacks discard_unbound_private_file", async () => {
    getCapabilityMock.mockResolvedValueOnce({
      availableActions: ["create_private_file_download_ticket"],
      action: { key: "create_private_file_download_ticket", enabled: true }
    });

    const result = await discardUnlinkedPrivateFileWithCapability("file-bound-2");
    expect(getCapabilityMock).toHaveBeenCalledWith("file-bound-2");
    expect(deleteFileMock).not.toHaveBeenCalled();
    expect(result).toBeNull();
  });

  it("silently returns null when capability or delete fails (403/404/409/network)", async () => {
    getCapabilityMock.mockRejectedValueOnce(Object.assign(new Error("Forbidden"), { status: 403 }));
    expect(await discardUnlinkedPrivateFileWithCapability("file-other-3")).toBeNull();
    expect(deleteFileMock).not.toHaveBeenCalled();

    getCapabilityMock.mockResolvedValueOnce({
      availableActions: ["create_private_file_download_ticket", "discard_unbound_private_file"],
      action: { key: "create_private_file_download_ticket", enabled: true }
    });
    deleteFileMock.mockRejectedValueOnce(Object.assign(new Error("Conflict"), { status: 409 }));
    expect(await discardUnlinkedPrivateFileWithCapability("file-draft-4")).toBeNull();

    expect(await discardUnlinkedPrivateFileWithCapability("   ")).toBeNull();
  });
});
