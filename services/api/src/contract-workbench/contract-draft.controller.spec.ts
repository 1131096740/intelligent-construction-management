import { ContractDraftController } from "./contract-draft.controller";
import { RequestMethod } from "@nestjs/common";
import { RouteParamtypes } from "@nestjs/common/enums/route-paramtypes.enum";
import { METHOD_METADATA, PATH_METADATA, ROUTE_ARGS_METADATA } from "@nestjs/common/constants";
import { REQUIRED_PROJECT_ACTION_KEY } from "../auth/decorators/require-project-role.decorator";

describe("ContractDraftController", () => {
  function makeController() {
    const aggregate = {
      getWorkbench: jest.fn().mockResolvedValue({ version: { id: "cv-1" } }),
      saveAggregate: jest.fn().mockResolvedValue({
        contractVersionId: "cv-1",
        draftRevision: 8
      }),
      uploadPrivateFile: jest.fn().mockResolvedValue({ id: "file-1" })
    };
    const editLease = {
      acquire: jest.fn().mockResolvedValue({ token: "lease-token" }),
      heartbeat: jest.fn().mockResolvedValue({ leaseRevision: 1 }),
      takeOver: jest.fn().mockResolvedValue({ token: "replacement-token" }),
      release: jest.fn().mockResolvedValue({ released: true })
    };
    const v2Submission = {
      submit: jest.fn().mockResolvedValue({
        contractVersionId: "cv-1",
        approvalInstanceId: "approval-1",
        formalCode: "HT-20260728-001",
        status: "in_approval"
      })
    };
    const deletion = {
      deletePristineDraft: jest.fn().mockResolvedValue({
        contractVersionId: "cv-1",
        status: "deleted",
        lifecycleKind: "pristine_draft"
      })
    };
    const documents = {
      queueDraftPreview: jest.fn().mockResolvedValue({
        generationId: "document-1",
        status: "queued",
        sourceRevision: 8
      })
    };
    return {
      aggregate,
      editLease,
      v2Submission,
      deletion,
      documents,
      controller: new ContractDraftController(
        aggregate as never,
        editLease as never,
        deletion as never,
        documents as never,
        v2Submission as never
      )
    };
  }

  it("forwards the exact route version and authenticated user", async () => {
    const { aggregate, controller } = makeController();

    await expect(
      controller.workbench("cv-1", { id: "actor-1" } as never)
    ).resolves.toEqual({ version: { id: "cv-1" } });
    expect(aggregate.getWorkbench).toHaveBeenCalledWith("cv-1", "actor-1");
  });

  it("protects the lifecycle capability GET with the same project action as abandonment", () => {
    expect(
      Reflect.getMetadata(
        REQUIRED_PROJECT_ACTION_KEY,
        ContractDraftController.prototype.workbench
      )
    ).toBe("contract.create");
  });

  it("protects aggregate PUT with the contract create project action", () => {
    expect(
      Reflect.getMetadata(
        REQUIRED_PROJECT_ACTION_KEY,
        ContractDraftController.prototype.saveDraft
      )
    ).toBe("contract.create");
  });

  it("uploads a private file through the exact contract version boundary", async () => {
    const { aggregate, controller } = makeController();
    const file = {
      originalname: "授权书.pdf",
      mimetype: "application/pdf",
      size: 128,
      buffer: Buffer.from("private-file")
    };

    await expect(
      controller.uploadPrivateFile(
        "cv-1",
        file,
        { id: "owner-1" } as never,
        { idempotencyKey: "upload-key-1" }
      )
    ).resolves.toEqual({ id: "file-1" });
    expect(aggregate.uploadPrivateFile).toHaveBeenCalledWith(
      "cv-1",
      "owner-1",
      expect.objectContaining({
        originalName: "授权书.pdf",
        mimeType: "application/pdf",
        sizeBytes: 128,
        buffer: file.buffer,
        idempotencyKey: "upload-key-1"
      })
    );
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        ContractDraftController.prototype.uploadPrivateFile
      )
    ).toBe(":contractVersionId/files");
    expect(
      Reflect.getMetadata(
        REQUIRED_PROJECT_ACTION_KEY,
        ContractDraftController.prototype.uploadPrivateFile
      )
    ).toBe("contract.create");
  });

  it("forwards disk tempFilePath when multipart upload spills to disk", async () => {
    const { aggregate, controller } = makeController();
    const file = {
      originalname: "大体积扫描件.pdf",
      mimetype: "application/pdf",
      size: 8 * 1024 * 1024,
      path: "/tmp/upload-spilled-draft.tmp"
    };

    await expect(
      controller.uploadPrivateFile(
        "cv-1",
        file,
        { id: "owner-1" } as never,
        { idempotencyKey: "upload-key-disk" }
      )
    ).resolves.toEqual({ id: "file-1" });
    expect(aggregate.uploadPrivateFile).toHaveBeenCalledWith(
      "cv-1",
      "owner-1",
      expect.objectContaining({
        originalName: "大体积扫描件.pdf",
        sizeBytes: 8 * 1024 * 1024,
        tempFilePath: "/tmp/upload-spilled-draft.tmp",
        idempotencyKey: "upload-key-disk"
      })
    );
  });

  it("passes multipart upload metadata as an object to the API validation pipe", () => {
    const metadata = Reflect.getMetadata(
      ROUTE_ARGS_METADATA,
      ContractDraftController,
      "uploadPrivateFile"
    ) as Record<string, { data?: string }>;
    const bodyMetadata = Object.entries(metadata).find(([key]) =>
      key.startsWith(`${RouteParamtypes.BODY}:`)
    );

    expect(bodyMetadata).toBeDefined();
    expect(bodyMetadata?.[1].data).toBeUndefined();
  });

  it("queues preview generation for the exact saved revision", async () => {
    const { controller, documents } = makeController();

    await expect(
      controller.generatePreview(
        "cv-1",
        { sourceRevision: 8 },
        { id: "owner-1" } as never
      )
    ).resolves.toEqual({
      generationId: "document-1",
      status: "queued",
      sourceRevision: 8
    });
    expect(documents.queueDraftPreview).toHaveBeenCalledWith(
      "cv-1",
      "owner-1",
      { sourceRevision: 8 }
    );
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        ContractDraftController.prototype.generatePreview
      )
    ).toBe(":contractVersionId/preview-generation");
  });

  it("forwards edit lease acquisition, heartbeat, takeover and release", async () => {
    const { controller, editLease } = makeController();

    await controller.acquireEditLease("cv-1", { id: "owner-1" } as never);
    await controller.heartbeatEditLease("cv-1", "lease-token");
    await controller.takeOverEditLease(
      "cv-1",
      { id: "director-1" } as never,
      { currentPassword: "current-password" }
    );
    await controller.releaseEditLease("cv-1", "replacement-token");

    expect(editLease.acquire).toHaveBeenCalledWith("cv-1", "owner-1");
    expect(editLease.heartbeat).toHaveBeenCalledWith("cv-1", "lease-token");
    expect(editLease.takeOver).toHaveBeenCalledWith("cv-1", "director-1", {
      currentPassword: "current-password"
    });
    expect(editLease.release).toHaveBeenCalledWith(
      "cv-1",
      "replacement-token"
    );
  });

  it("protects preview and every edit-lease mutation with the workbench project action", () => {
    for (const handler of [
      "generatePreview",
      "acquireEditLease",
      "heartbeatEditLease",
      "takeOverEditLease",
      "releaseEditLease"
    ] as const) {
      expect(
        Reflect.getMetadata(
          REQUIRED_PROJECT_ACTION_KEY,
          ContractDraftController.prototype[handler]
        )
      ).toBe("contract.create");
    }
  });

  it("forwards the global aggregate save with the opaque lease token", async () => {
    const { aggregate, controller } = makeController();
    const body = {
      idempotencyKey: "7ea6e68d-18cd-4ca7-83b8-99e7d1457125",
      expectedRevision: 7
    };

    await expect(
      controller.saveDraft(
        "cv-1",
        "opaque-lease-token",
        body as never,
        { id: "owner-1" } as never
      )
    ).resolves.toEqual({
      contractVersionId: "cv-1",
      draftRevision: 8
    });
    expect(aggregate.saveAggregate).toHaveBeenCalledWith(
      "cv-1",
      "owner-1",
      "opaque-lease-token",
      body
    );
  });

  it("publishes the global save and daily delete on their exact HTTP contracts", () => {
    expect(
      Reflect.getMetadata(
        METHOD_METADATA,
        ContractDraftController.prototype.saveDraft
      )
    ).toBe(RequestMethod.PUT);
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        ContractDraftController.prototype.saveDraft
      )
    ).toBe(":contractVersionId");
    expect(
      Reflect.getMetadata(
        METHOD_METADATA,
        ContractDraftController.prototype.deleteDraft
      )
    ).toBe(RequestMethod.DELETE);
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        ContractDraftController.prototype.deleteDraft
      )
    ).toBe(":contractVersionId");
    expect(
      Reflect.getMetadata(
        REQUIRED_PROJECT_ACTION_KEY,
        ContractDraftController.prototype.deleteDraft
      )
    ).toBe("contract.draft.delete");
  });

  it("delegates confirmed deletion to the pristine-draft deletion command", async () => {
    const { deletion, controller } = makeController();
    const body = { expectedRevision: 7 };

    await expect(
      controller.deleteDraft("cv-1", body, { id: "director-1" } as never)
    ).resolves.toMatchObject({
      status: "deleted",
      lifecycleKind: "pristine_draft"
    });
    expect(deletion.deletePristineDraft).toHaveBeenCalledWith(
      "cv-1",
      "director-1",
      body
    );
  });

  it("rejects obsolete submission requests without a protocol", () => {
    const { controller } = makeController();
    const body = {
      expectedRevision: 8,
      idempotencyKey: "7ea6e68d-18cd-4ca7-83b8-99e7d1457125"
    };
    expect(() => controller.submitDraft("cv-1", "opaque-lease-token", body, { id: "owner-1" } as never))
      .toThrow(/旧合同提交入口已停止使用/u);
  });

  it("delegates version-scoped submission with revision, idempotency and lease", async () => {
    const { v2Submission, controller } = makeController();
    const body = {
      submissionProtocolVersion: 2 as const,
      expectedRevision: 8,
      idempotencyKey: "7ea6e68d-18cd-4ca7-83b8-99e7d1457125"
    };

    await expect(
      controller.submitDraft(
        "cv-1",
        "opaque-lease-token",
        body,
        { id: "owner-1" } as never
      )
    ).resolves.toMatchObject({
      approvalInstanceId: "approval-1",
      formalCode: "HT-20260728-001"
    });
    expect(v2Submission.submit).toHaveBeenCalledWith(
      "cv-1",
      "owner-1",
      body,
      "opaque-lease-token"
    );
    expect(
      Reflect.getMetadata(
        METHOD_METADATA,
        ContractDraftController.prototype.submitDraft
      )
    ).toBe(RequestMethod.POST);
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        ContractDraftController.prototype.submitDraft
      )
    ).toBe(":contractVersionId/submission");
    expect(
      Reflect.getMetadata(
        REQUIRED_PROJECT_ACTION_KEY,
        ContractDraftController.prototype.submitDraft
      )
    ).toBe("contract.submit");
  });
});
