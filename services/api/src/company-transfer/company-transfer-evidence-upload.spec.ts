import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException
} from "@nestjs/common";
import { CompanyTransferController } from "./company-transfer.controller";
import { CompanyTransferService } from "./company-transfer.service";

describe("POST /company-transfers/evidence-file-uploads", () => {
  const sampleFile = {
    originalname: "互转申请依据.pdf",
    mimetype: "application/pdf",
    size: 512,
    buffer: Buffer.from("%PDF-1.4\n")
  };

  function buildService(options: {
    globalRoles?: string[];
    visibleProjectIds?: string[];
    projectRoles?: Record<string, string[]>;
    withFileService?: boolean;
  } = {}) {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue(
        (options.globalRoles ?? []).map((key) => ({ key }))
      )
    };
    const prisma = {
      $transaction: jest.fn(async (work: (client: unknown) => Promise<unknown>) => work(tx))
    };
    const visibility = {
      visibleProjectIdsInTransaction: jest
        .fn()
        .mockResolvedValue(options.visibleProjectIds ?? []),
      effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
        new Map(Object.entries(options.projectRoles ?? {}))
      )
    };
    const uploadPrivateFile = jest.fn().mockResolvedValue({
      id: "file-ct-1",
      originalName: "互转申请依据.pdf",
      mimeType: "application/pdf",
      sizeBytes: 512
    });
    const files = options.withFileService === false ? undefined : { uploadPrivateFile };

    const service = new CompanyTransferService(
      prisma as never,
      visibility as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      files as never
    );

    return { service, uploadPrivateFile, visibility };
  }

  it.each(["finance_staff", "finance_director"])(
    "allows global %s to upload company transfer evidence files",
    async (role) => {
      const { service, uploadPrivateFile } = buildService({ globalRoles: [role] });
      await expect(
        service.uploadEvidenceFile("user-1", sampleFile as never, "idem-1")
      ).resolves.toMatchObject({ id: "file-ct-1" });
      expect(uploadPrivateFile).toHaveBeenCalledWith(
        expect.objectContaining({
          originalName: "互转申请依据.pdf",
          uploadedByUserId: "user-1",
          idempotencyKey: "idem-1"
        })
      );
    }
  );

  it("allows global comprehensive_director with visible projects and rejects when no projects are visible", async () => {
    const allowed = buildService({
      globalRoles: ["comprehensive_director"],
      visibleProjectIds: ["proj-1"]
    });
    await expect(
      allowed.service.uploadEvidenceFile("comp-1", sampleFile as never)
    ).resolves.toMatchObject({ id: "file-ct-1" });

    const noProjects = buildService({
      globalRoles: ["comprehensive_director"],
      visibleProjectIds: []
    });
    await expect(
      noProjects.service.uploadEvidenceFile("comp-1", sampleFile as never)
    ).rejects.toThrow(ForbiddenException);
  });

  it("allows project-scoped finance_staff / finance_director on a visible project", async () => {
    const { service, uploadPrivateFile } = buildService({
      globalRoles: [],
      visibleProjectIds: ["proj-1"],
      projectRoles: { "proj-1": ["finance_staff"] }
    });
    await expect(
      service.uploadEvidenceFile("proj-fin-1", sampleFile as never)
    ).resolves.toMatchObject({ id: "file-ct-1" });
    expect(uploadPrivateFile).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["super_admin", ["super_admin"]],
    ["employee", ["employee"]],
    ["chairman", ["chairman"]],
    ["general_manager", ["general_manager"]],
    ["finance_accountant", ["finance_accountant"]],
    ["project_manager", []]
  ])("rejects %s with 403", async (_label, globalRoles) => {
    const { service, uploadPrivateFile } = buildService({
      globalRoles,
      visibleProjectIds: ["proj-1"],
      projectRoles: { "proj-1": ["project_manager"] }
    });
    await expect(
      service.uploadEvidenceFile("denied-user", sampleFile as never)
    ).rejects.toThrow(ForbiddenException);
    expect(uploadPrivateFile).not.toHaveBeenCalled();
  });

  it("rejects missing file with 400 and missing FileService with 503", async () => {
    const { service } = buildService({ globalRoles: ["finance_staff"] });
    await expect(service.uploadEvidenceFile("user-1", undefined)).rejects.toThrow(
      BadRequestException
    );

    const noFileSvc = buildService({ globalRoles: ["finance_staff"], withFileService: false });
    await expect(
      noFileSvc.service.uploadEvidenceFile("user-1", sampleFile as never)
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it("wires CompanyTransferController.uploadEvidenceFile to service.uploadEvidenceFile", async () => {
    const uploadEvidenceFile = jest.fn().mockResolvedValue({ id: "file-ct-1" });
    const controller = new CompanyTransferController(
      { uploadEvidenceFile } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );

    await expect(
      controller.uploadEvidenceFile(
        { id: "user-1" } as never,
        sampleFile as never,
        { idempotencyKey: "idem-2" }
      )
    ).resolves.toEqual({ id: "file-ct-1" });
    expect(uploadEvidenceFile).toHaveBeenCalledWith("user-1", sampleFile, "idem-2");
  });
});
