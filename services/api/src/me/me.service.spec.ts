jest.mock("../contract-ledger/contract-relationship-summary",()=>({addContractRelationshipSummaries:jest.fn(async(_tx,items)=>items)}));
jest.mock("../contract-ledger/contract-handling-workitems",()=>({contractHandlingWorkItems:jest.fn().mockResolvedValue([])}));
import { Prisma } from "@prisma/client";
import * as principalReturnProjection from "./principal-return-work-items";
import { createHash } from "node:crypto";
import { enableMeReadCacheForClient, invalidateMeReadCache } from "./me-read-cache";
import { MeService, type WorkItem } from "./me.service";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=",
  "base64"
);

describe("MeService", () => {
  it("合同履约确认轮次进入合同待办：职责人直接可办，被委托人凭全局委托可办，办结后消失", async () => {
    const instance = {
      id: "wc-flow", businessType: "contract_work_completion", businessId: "completion-1",
      status: "in_progress", currentNodeIndex: 0, applicantUserId: "creator", createdAt: new Date(), updatedAt: new Date(),
      frozenNodes: [{ name: "合同部主管", mode: "any", roleKeys: ["contract_director"], approvedRoleKeys: [],
        protocolVersion: 1, executionMode: "parallel", candidateUserIdsByRole: { contract_director: ["director"] } }]
    };
    const prisma = {
      approvalInstance: { findMany: jest.fn().mockResolvedValue([instance]) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      contractWorkCompletion: { findMany: jest.fn().mockResolvedValue([{ id: "completion-1", contractVersionId: "version-1",
        work: "主体结构完成", amountYuan: { toString: () => "125.5000" } }]) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([{ id: "version-1", contractId: "contract-1" }]) },
      contract: { findMany: jest.fn().mockResolvedValue([{ id: "contract-1", projectId: "project-1", code: "HT-100" }]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", name: "一号项目" }]) },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "director", isActive: true }, { id: "delegate", isActive: true },
        { id: "outsider", isActive: true }, { id: "creator", isActive: true }]) },
      approvalDelegation: { groupBy: jest.fn(async ({ where }: { where: { toUserId: string } }) =>
        where.toUserId === "delegate" ? [{ fromUserId: "director" }] : []) },
      userPosition: { findMany: jest.fn(async ({ where }: { where: { userId: string } }) =>
        where.userId === "director" ? [{ positionId: "p-director" }] : []) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "p-director", key: "contract_director" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new MeService(prisma as never, {} as never) as unknown as {
      approvalWorkItems(scopes: Array<{ projectId: string; roleKeys: string[] }>, userId: string,
        mode: "pending" | "started" | "delegated", evaluatedAt: Date, scope?: "contract"): Promise<WorkItem[]>;
    };
    const now = new Date();
    const directorScopes = [{ projectId: "project-1", roleKeys: ["contract_director"] }];
    const delegateScopes = [{ projectId: "project-1", roleKeys: [] as string[] }];

    const direct = await service.approvalWorkItems(directorScopes, "director", "pending", now, "contract");
    expect(direct).toEqual([expect.objectContaining({
      businessType: "contract_work_completion", businessId: "completion-1", businessCode: "HT-100",
      title: "履约确认：主体结构完成", projectName: "一号项目", amountText: "¥125.50",
      targetPath: "/合同管理/HT-100", currentNode: "合同部主管"
    })]);
    expect(await service.approvalWorkItems(delegateScopes, "outsider", "pending", now, "contract")).toEqual([]);
    const delegated = await service.approvalWorkItems(delegateScopes, "delegate", "pending", now, "contract");
    expect(delegated).toEqual([expect.objectContaining({ businessType: "contract_work_completion", businessId: "completion-1" })]);

    instance.frozenNodes = [{ ...instance.frozenNodes[0], approvedRoleKeys: ["contract_director"] }] as unknown as typeof instance.frozenNodes;
    expect(await service.approvalWorkItems(directorScopes, "director", "pending", now, "contract")).toEqual([]);
    expect(await service.approvalWorkItems(delegateScopes, "delegate", "pending", now, "contract")).toEqual([]);
  });

  it("keeps legacy upload work separate from governed archive confirmation", async () => {
    const prisma = {
      $queryRaw:jest.fn().mockResolvedValue([]),
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      contract: { findMany: jest.fn() }
    };
    const service = new MeService(prisma as never, {} as never) as unknown as {
      settlementArchiveWorkItems(
        projectIds: string[],
        statuses: string[],
        names: ReadonlyMap<string, string>,
        currentNode: string,
        nextAction: string,
        tone: string,
        governanceMode: "governed" | "legacy"
      ): Promise<unknown[]>;
    };

    await service.settlementArchiveWorkItems(
      ["project-1"],
      ["approved_pending_archive"],
      new Map(),
      "上传结算签认件",
      "上传后等待确认",
      "primary",
      "legacy"
    );
    await service.settlementArchiveWorkItems(
      ["project-1"],
      ["pending_archive_confirm"],
      new Map(),
      "确认最终结算文件",
      "确认后生效",
      "warning",
      "governed"
    );

    expect(prisma.settlement.findMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: {
          projectId: { in: ["project-1"] },
          status: { in: ["approved_pending_archive"] },
          governanceVersion: null
        }
      })
    );
    expect(prisma.settlement.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: {
          projectId: { in: ["project-1"] },
          status: { in: ["pending_archive_confirm"] },
          governanceVersion: 1
        }
      })
    );
  });

  it("creates one retry work item only for visible governed generation failures", async () => {
    const prisma = {
      $queryRaw:jest.fn().mockResolvedValue([]),
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-1",
            projectId: "project-1",
            contractId: "contract-1",
            code: "JS-001",
            periodLabel: "2026-07",
            amountCents: 10000n,
            updatedAt: new Date("2026-07-17T01:00:00.000Z")
          },
          {
            id: "settlement-2",
            projectId: "project-1",
            contractId: "contract-2",
            code: "JS-002",
            periodLabel: "2026-07",
            amountCents: 20000n,
            updatedAt: new Date("2026-07-17T02:00:00.000Z")
          },
          {
            id: "settlement-3",
            projectId: "project-1",
            contractId: "contract-3",
            code: "JS-003",
            periodLabel: "2026-07",
            amountCents: 30000n,
            updatedAt: new Date("2026-07-17T03:00:00.000Z")
          },
          {
            id: "settlement-4",
            projectId: "project-1",
            contractId: "contract-4",
            code: "JS-004",
            periodLabel: "2026-07",
            amountCents: 40000n,
            updatedAt: new Date("2026-07-17T04:00:00.000Z")
          }
        ])
      },
      settlementSignedDocumentGenerationClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            settlementId: "settlement-1",
            status: "pending",
            claimedAt: new Date(),
            uploadedFileId: null,
            safeFailureCode: null
          },
          {
            settlementId: "settlement-2",
            status: "failed",
            claimedAt: new Date(),
            uploadedFileId: null,
            safeFailureCode: "render_failed"
          },
          {
            settlementId: "settlement-3",
            status: "uploaded",
            claimedAt: new Date(),
            uploadedFileId: "file-3",
            safeFailureCode: null
          },
          {
            settlementId: "settlement-4",
            status: "pending",
            claimedAt: new Date(Date.now() - 6 * 60 * 1000),
            uploadedFileId: null,
            safeFailureCode: null
          }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "contract-2", name: "已失败结算的合同" },
          { id: "contract-3", name: "已上传未激活的合同" },
          { id: "contract-4", name: "租约超时的合同" }
        ])
      }
    };
    const service = new MeService(prisma as never, {} as never) as unknown as {
      failedSettlementGenerationWorkItems(
        projectIds: string[],
        names: ReadonlyMap<string, string>
      ): Promise<Array<{ id: string; currentNode: string; nextAction: string }>>;
    };

    const items = await service.failedSettlementGenerationWorkItems(
      ["project-1"],
      new Map([["project-1", "项目一"]])
    );

    expect(prisma.settlement.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          projectId: { in: ["project-1"] },
          governanceVersion: 1,
          status: "pending_generation"
        }
      })
    );
    expect(prisma.settlementSignedDocumentGenerationClaim.findMany).toHaveBeenCalledWith({
      where: {
        settlementId: {
          in: ["settlement-1", "settlement-2", "settlement-3", "settlement-4"]
        }
      },
      select: {
        settlementId: true,
        status: true,
        claimedAt: true,
        uploadedFileId: true,
        safeFailureCode: true
      }
    });
    expect(items).toEqual([
      expect.objectContaining({
        id: "settlement-generation-retry:settlement-2",
        currentNode: "最终结算文件生成失败",
        nextAction: "重试生成结算签名合成件"
      }),
      expect.objectContaining({
        id: "settlement-generation-retry:settlement-3",
        currentNode: "最终结算文件生成失败",
        nextAction: "重试生成结算签名合成件"
      }),
      expect.objectContaining({
        id: "settlement-generation-retry:settlement-4",
        currentNode: "最终结算文件生成失败",
        nextAction: "重试生成结算签名合成件"
      })
    ]);
  });

  it("keeps the historical final-file upload task and omits independent seal completion", async () => {
    const prisma = {
      $queryRaw:jest.fn().mockResolvedValue([]),
      contractSealTask: { findMany: jest.fn().mockResolvedValue([
        { contractVersionId: "version-1" },
        { contractVersionId: "version-2" }
      ]) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([
        {
          id: "version-1",
          contractId: "contract-1",
          status: "in_seal",
          amountCents: 100n,
          updatedAt: new Date()
        },
        {
          id: "version-2",
          contractId: "contract-2",
          status: "seal_approved_pending_archive",
          amountCents: 200n,
          updatedAt: new Date()
        }
      ]) },
      contract: { findMany: jest.fn().mockResolvedValue([
        { id: "contract-1", projectId: "project-1", code: "HT-1", temporaryCode: null, name: "合同一" },
        { id: "contract-2", projectId: "project-1", code: "HT-2", temporaryCode: null, name: "合同二" }
      ]) }
    };
    const service = new MeService(prisma as never, {} as never);
    const items = await (service as unknown as {
      contractSealFinalUploadWorkItems(
        userId: string,
        names: ReadonlyMap<string, string>
      ): Promise<Array<{ currentNode: string; nextAction: string }>>;
    }).contractSealFinalUploadWorkItems("handler-1", new Map([["project-1", "项目一"]]));

    expect(items.map((item) => item.currentNode)).toEqual(["上传双方最终版"]);
    expect(items.map((item) => item.nextAction)).toEqual([
      "上传双方最终签署 PDF"
    ]);
  });
  it("uploads a PNG signature and records it on the user", async () => {
    const prisma = { user: { update: jest.fn().mockResolvedValue({}) } };
    const files = { uploadPrivateFile: jest.fn().mockResolvedValue({ id: "file-9" }) };
    const service = new MeService(prisma as never, files as never);

    const result = await service.setSignature("user-1", {
      originalName: "sig.png",
      mimeType: "image/png",
      sizeBytes: PNG.length,
      buffer: PNG
    });

    expect(result.signatureFileId).toBe("file-9");
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { signatureFileId: "file-9" }
    });
  });

  it("creates an immutable canvas signature version and keeps the preview fallback current", async () => {
    const tx = {
      fileObject: { findUnique: jest.fn().mockResolvedValue({ contentSha256: "", storageStatus: "active" }) },
      handwrittenSignatureVersion: { create: jest.fn().mockResolvedValue({ id: "canvas-version-1" }) },
      user: { update: jest.fn().mockResolvedValue({}) }
    };
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const files = { uploadPrivateFile: jest.fn().mockResolvedValue({ id: "canvas-file-1" }) };
    const audit = { record: jest.fn().mockResolvedValue({}) };
    const service = new MeService(prisma as never, files as never, audit as never);
    const input = { originalName: "ignored.png", mimeType: "image/png", sizeBytes: PNG.length, buffer: PNG };
    const sha256 = createHash("sha256").update(PNG).digest("hex");
    tx.fileObject.findUnique.mockResolvedValue({ contentSha256: sha256, storageStatus: "active" });

    await expect(service.setCanvasSignature("user-1", input)).resolves.toEqual({
      signatureFileId: "canvas-file-1", signatureVersionId: "canvas-version-1"
    });
    expect(tx.handwrittenSignatureVersion.create).toHaveBeenCalledWith({
      data: { userId: "user-1", fileId: "canvas-file-1", contentSha256: sha256, source: "canvas" }
    });
    expect(tx.user.update).toHaveBeenCalledWith({ where: { id: "user-1" }, data: { signatureFileId: "canvas-file-1" } });
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "user-1",
      action: "me.signature.canvas.update",
      businessType: "handwritten_signature_version",
      businessId: "canvas-version-1",
      metadata: {
        fileId: "canvas-file-1",
        source: "direct"
      }
    });
  });

  it("locks an open handoff and records its completion with the signature version", async () => {
    const token = "opaque-token";
    const sha256 = createHash("sha256").update(PNG).digest("hex");
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{
        id: "handoff-1",
        ownerUserId: "user-1",
        expiresAt: new Date(Date.now() + 60_000),
        invalidatedAt: null,
        completedAt: null
      }]),
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({ contentSha256: sha256, storageStatus: "active" })
      },
      handwrittenSignatureVersion: {
        create: jest.fn().mockResolvedValue({ id: "canvas-version-1" })
      },
      handwrittenSignatureHandoff: { update: jest.fn().mockResolvedValue({}) },
      user: { update: jest.fn().mockResolvedValue({}) }
    };
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const files = { uploadPrivateFile: jest.fn().mockResolvedValue({ id: "canvas-file-1" }) };
    const audit = { record: jest.fn().mockResolvedValue({}) };
    const service = new MeService(prisma as never, files as never, audit as never);
    const input = {
      originalName: "ignored.png",
      mimeType: "image/png",
      sizeBytes: PNG.length,
      buffer: PNG
    };

    await expect(service.setCanvasSignature("user-1", input, { handoffToken: token })).resolves.toEqual({
      signatureFileId: "canvas-file-1",
      signatureVersionId: "canvas-version-1"
    });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.handwrittenSignatureHandoff.update).toHaveBeenCalledWith({
      where: { id: "handoff-1" },
      data: { completedAt: expect.any(Date), signatureVersionId: "canvas-version-1" }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
      actorUserId: "user-1",
      action: "me.signature.canvas.update",
      businessType: "handwritten_signature_version",
      businessId: "canvas-version-1",
      metadata: {
        fileId: "canvas-file-1",
        source: "handoff",
        handoffId: "handoff-1"
      }
    }));
  });

  it("does not report canvas signature success when the domain audit fails", async () => {
    const sha256 = createHash("sha256").update(PNG).digest("hex");
    const tx = {
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({ contentSha256: sha256, storageStatus: "active" })
      },
      handwrittenSignatureVersion: {
        create: jest.fn().mockResolvedValue({ id: "canvas-version-1" })
      },
      user: { update: jest.fn().mockResolvedValue({}) }
    };
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const files = { uploadPrivateFile: jest.fn().mockResolvedValue({ id: "canvas-file-1" }) };
    const audit = { record: jest.fn().mockRejectedValue(new Error("audit unavailable")) };
    const service = new MeService(prisma as never, files as never, audit as never);

    await expect(service.setCanvasSignature("user-1", {
      originalName: "ignored.png",
      mimeType: "image/png",
      sizeBytes: PNG.length,
      buffer: PNG
    })).rejects.toThrow("audit unavailable");
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("publishes only authenticated self-service canvas signature capabilities", () => {
    const service = new MeService({} as never, {} as never);

    expect(service.getCanvasSignatureCapabilities("user-1")).toEqual({
      availableActions: [
        "upload_canvas_signature",
        "create_canvas_signature_handoff"
      ]
    });
  });

  it("does not treat a legacy upload as a canvas signature version", async () => {
    const prisma = { user: { update: jest.fn().mockResolvedValue({}) } };
    const files = { uploadPrivateFile: jest.fn().mockResolvedValue({ id: "legacy-file-1" }) };
    const service = new MeService(prisma as never, files as never);

    await service.setSignature("user-1", { originalName: "legacy.png", mimeType: "image/png", sizeBytes: PNG.length, buffer: PNG });
    expect(files.uploadPrivateFile).toHaveBeenCalled();
    expect((prisma as Record<string, unknown>).handwrittenSignatureVersion).toBeUndefined();
  });

  it("creates a five-minute opaque desktop handoff and invalidates the previous open handoff", async () => {
    const tx = {
      handwrittenSignatureHandoff: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockResolvedValue({})
      }
    };
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const service = new MeService(prisma as never, {} as never);
    const before = Date.now();

    const result = await service.createCanvasSignatureHandoff("user-1");

    expect(result.token).toMatch(/^[A-Za-z0-9_-]{40,}$/u);
    expect(Date.parse(result.expiresAt)).toBeGreaterThanOrEqual(before + 5 * 60 * 1000 - 1_000);
    expect(tx.handwrittenSignatureHandoff.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ ownerUserId: "user-1", completedAt: null, invalidatedAt: null })
    }));
    expect(tx.handwrittenSignatureHandoff.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ ownerUserId: "user-1", tokenHash: expect.stringMatching(/^[a-f0-9]{64}$/u) })
    }));
  });

  it("only exposes a completed handoff status to the same account", async () => {
    const token = "opaque-token";
    const prisma = {
      $queryRaw:jest.fn().mockResolvedValue([]),
      handwrittenSignatureHandoff: {
        findUnique: jest.fn().mockResolvedValue({
          ownerUserId: "user-1",
          expiresAt: new Date(Date.now() + 60_000),
          invalidatedAt: null,
          completedAt: new Date("2026-07-23T08:00:00.000Z"),
          signatureVersionId: "version-1"
        })
      }
    };
    const service = new MeService(prisma as never, {} as never);

    await expect(service.getCanvasSignatureHandoff("user-1", token)).resolves.toMatchObject({
      completedAt: "2026-07-23T08:00:00.000Z",
      signatureVersionId: "version-1",
      availableActions: []
    });
    await expect(service.getCanvasSignatureHandoff("other-user", token)).rejects.toThrow("同一账号");
  });

  it("publishes handoff completion only while the same-account token is open", async () => {
    const prisma = {
      $queryRaw:jest.fn().mockResolvedValue([]),
      handwrittenSignatureHandoff: {
        findUnique: jest.fn().mockResolvedValue({
          ownerUserId: "user-1",
          expiresAt: new Date(Date.now() + 60_000),
          invalidatedAt: null,
          completedAt: null,
          signatureVersionId: null
        })
      }
    };
    const service = new MeService(prisma as never, {} as never);

    await expect(service.getCanvasSignatureHandoff("user-1", "opaque-token")).resolves.toMatchObject({
      availableActions: ["complete_canvas_signature_handoff"]
    });
  });

  it("rejects a non-image disguised as an image mime type in business Chinese", async () => {
    const prisma = { user: { update: jest.fn() } };
    const files = { uploadPrivateFile: jest.fn() };
    const service = new MeService(prisma as never, files as never);

    await expect(
      service.setSignature("user-1", {
        originalName: "evil.png",
        mimeType: "image/png",
        sizeBytes: 4,
        buffer: Buffer.from("notpng")
      })
    ).rejects.toThrow("个人签名图片只能上传 PNG 或 JPEG 格式");
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
  });

  it("validates PNG IHDR chunk length/type/dimensions on setCanvasSignature and setSignature", async () => {
    const makePngWithHeader = (
      width: number,
      height: number,
      options: { chunkLength?: number; chunkType?: string } = {}
    ) => {
      const buf = Buffer.from(PNG);
      buf.writeUInt32BE(options.chunkLength ?? 13, 8);
      buf.write(options.chunkType ?? "IHDR", 12, 4, "ascii");
      buf.writeUInt32BE(width >>> 0, 16);
      buf.writeUInt32BE(height >>> 0, 20);
      return buf;
    };

    const files = { uploadPrivateFile: jest.fn().mockResolvedValue({ id: "file-ok" }) };
    const tx = {
      fileObject: { findUnique: jest.fn() },
      handwrittenSignatureVersion: { create: jest.fn().mockResolvedValue({ id: "ver-ok" }) },
      user: { update: jest.fn().mockResolvedValue({}) }
    };
    const prisma = {
      $transaction: jest.fn(async (cb) => cb(tx)),
      user: { update: jest.fn().mockResolvedValue({}) }
    };
    const audit = { record: jest.fn().mockResolvedValue({}) };
    const service = new MeService(prisma as never, files as never, audit as never);

    // 1. Valid normal mobile/retina canvas PNG (e.g. 2400x960 and boundary 4096x4096)
    for (const [w, h] of [
      [1200, 480],
      [2400, 960],
      [4096, 4096]
    ] as const) {
      const buf = makePngWithHeader(w, h);
      tx.fileObject.findUnique.mockResolvedValueOnce({
        contentSha256: createHash("sha256").update(buf).digest("hex"),
        storageStatus: "active"
      });
      await expect(
        service.setCanvasSignature("user-1", {
          originalName: "canvas.png",
          mimeType: "image/png",
          sizeBytes: buf.length,
          buffer: buf
        })
      ).resolves.toEqual({ signatureFileId: "file-ok", signatureVersionId: "ver-ok" });
    }

    files.uploadPrivateFile.mockClear();

    // 2. Truncated PNG or malformed IHDR (wrong chunk length / wrong chunk type / truncated magic)
    const truncated = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    const wrongLen = makePngWithHeader(100, 100, { chunkLength: 12 });
    const wrongType = makePngWithHeader(100, 100, { chunkType: "tEXt" });
    for (const badPng of [truncated, wrongLen, wrongType]) {
      await expect(
        service.setCanvasSignature("user-1", {
          originalName: "bad.png",
          mimeType: "image/png",
          sizeBytes: badPng.length,
          buffer: badPng
        })
      ).rejects.toThrow("签名图片无法识别");
      await expect(
        service.setSignature("user-1", {
          originalName: "bad.png",
          mimeType: "image/png",
          sizeBytes: badPng.length,
          buffer: badPng
        })
      ).rejects.toThrow("个人签名图片只能上传 PNG 或 JPEG 格式");
    }

    // 3. Zero dimensions and pixel-bomb oversized dimensions (e.g. 50000x50000, 4097x1, 1x4097)
    for (const [w, h] of [
      [0, 100],
      [100, 0],
      [4097, 1],
      [1, 4097],
      [50_000, 50_000]
    ] as const) {
      const bomb = makePngWithHeader(w, h);
      await expect(
        service.setCanvasSignature("user-1", {
          originalName: "bomb.png",
          mimeType: "image/png",
          sizeBytes: bomb.length,
          buffer: bomb
        })
      ).rejects.toThrow("像素尺寸超出系统限制");
      await expect(
        service.setSignature("user-1", {
          originalName: "bomb.png",
          mimeType: "image/png",
          sizeBytes: bomb.length,
          buffer: bomb
        })
      ).rejects.toThrow("像素尺寸超出系统限制");
    }
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
  });

  it("validates JPEG SOF dimensions on setSignature without rejecting valid JPEG signatures", async () => {
    const makeJpeg = (width: number, height: number) => {
      // Minimal SOI + APP0 + SOF0 + EOI
      const buf = Buffer.from([
        0xff, 0xd8, // SOI
        0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, // APP0 (length=4)
        0xff, 0xc0, 0x00, 0x0b, 0x08, // SOF0 (length=11, precision=8)
        0x00, 0x00, // height
        0x00, 0x00, // width
        0x01, 0x01, 0x11, 0x00,
        0xff, 0xd9 // EOI
      ]);
      buf.writeUInt16BE(height, 13);
      buf.writeUInt16BE(width, 15);
      return buf;
    };

    const files = { uploadPrivateFile: jest.fn().mockResolvedValue({ id: "jpeg-ok" }) };
    const prisma = { user: { update: jest.fn().mockResolvedValue({}) } };
    const service = new MeService(prisma as never, files as never);

    // Valid smartphone JPEG (e.g. 4032x3024) succeeds
    const validJpeg = makeJpeg(4032, 3024);
    await expect(
      service.setSignature("user-1", {
        originalName: "sig.jpg",
        mimeType: "image/jpeg",
        sizeBytes: validJpeg.length,
        buffer: validJpeg
      })
    ).resolves.toEqual({ signatureFileId: "jpeg-ok" });

    // Oversized JPEG (5000x5000) and zero-dimension JPEG rejected before upload
    files.uploadPrivateFile.mockClear();
    await expect(
      service.setSignature("user-1", {
        originalName: "bomb.jpg",
        mimeType: "image/jpeg",
        sizeBytes: 23,
        buffer: makeJpeg(5000, 5000)
      })
    ).rejects.toThrow("像素尺寸超出系统限制");
    await expect(
      service.setSignature("user-1", {
        originalName: "bad.jpg",
        mimeType: "image/jpeg",
        sizeBytes: 4,
        buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9])
      })
    ).rejects.toThrow("个人签名图片只能上传 PNG 或 JPEG 格式");
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
  });

  it("uses a business download reason for signature preview tickets", async () => {
    const prisma = {
      $queryRaw:jest.fn().mockResolvedValue([]),
      user: { findUnique: jest.fn().mockResolvedValue({ id: "user-1", signatureFileId: "sig-1" }) },
      handwrittenSignatureVersion: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const files = { createDownloadTicket: jest.fn().mockResolvedValue({ downloadUrl: "/ticket" }) };
    const service = new MeService(prisma as never, files as never);

    await service.getSignatureTicket("user-1");

    expect(files.createDownloadTicket).toHaveBeenCalledWith("sig-1", {
      actorUserId: "user-1",
      downloadReason: "个人签名预览"
    });
  });

  it("builds workbench cards only from projects where the user has matching roles", async () => {
    const prisma = {
      $transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> => run(prisma),
      $queryRaw:jest.fn().mockResolvedValue([]),
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([
          { projectId: "project-1", positionKey: "contract_staff" }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "project-1" }, { id: "project-2" }])
      },
      position: { findMany: jest.fn() },
      contractTakeover: {
        count: jest.fn().mockImplementation(({ where }: {
          where: {
            projectId: unknown;
            OR?: unknown;
            historicalBalanceConfirmedAt?: unknown;
          };
        }) => {
          expect(where.projectId).toEqual({ in: ["project-1"] });
          if (where.OR) return 1;
          if (where.historicalBalanceConfirmedAt === null) return 1;
          return 2;
        })
      },
      approvalInstance: { findMany: jest.fn() },
      contractVersion: { findMany: jest.fn() },
      contract: { findMany: jest.fn() },
      settlement: { findMany: jest.fn() },
      paymentRequest: { findMany: jest.fn(), count: jest.fn() }
    };
    const service = new MeService(prisma as never, {} as never);

    const summary = await service.getWorkbenchSummary("user-1");

    expect(summary.visibleProjectCount).toBe(1);
    expect(summary.cards.map((card) => [card.id, card.count])).toEqual([
      ["contract_takeover_todo", 2],
      ["historical_balance_missing", 1],
      ["payment_blocked", 1]
    ]);
    expect(prisma.contractTakeover.count).toHaveBeenCalledTimes(3);
    expect(prisma.approvalInstance.findMany).not.toHaveBeenCalled();
  });

  it("counts only current approval nodes in visible projects", async () => {
    const prisma = {
      $transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> => run(prisma),
      $queryRaw:jest.fn().mockResolvedValue([]),
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([
          { projectId: "project-1", positionKey: "project_manager" }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "project-1" }, { id: "project-2" }])
      },
      position: { findMany: jest.fn() },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: { count: jest.fn().mockResolvedValue(0) },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            businessType: "settlement",
            businessId: "settlement-1",
            currentNodeIndex: 0,
            frozenNodes: [{ roleKeys: ["project_manager"] }]
          },
          {
            businessType: "payment_request",
            businessId: "payment-1",
            currentNodeIndex: 0,
            frozenNodes: [{ roleKeys: ["finance_director"] }]
          },
          {
            businessType: "payment_request",
            businessId: "payment-2",
            currentNodeIndex: 0,
            frozenNodes: [{ roleKeys: ["project_manager"] }]
          }
        ])
      },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: {
        findMany: jest.fn().mockResolvedValue([{ id: "settlement-1", projectId: "project-1" }])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          { id: "payment-1", projectId: "project-1" },
          { id: "payment-2", projectId: "project-2" }
        ]),
        count: jest.fn()
      }
    };
    const service = new MeService(prisma as never, {} as never);

    const summary = await service.getWorkbenchSummary("user-1");

    const approvalCard = summary.cards.find((card) => card.id === "approval_todo");
    expect(approvalCard).toMatchObject({
      count: 1,
      description: "合同 0 · 结算 1 · 付款 0 · 支出 0",
      targetPath: "/结算管理"
    });
  });

  it("separates pristine takeover drafts from pending and blocked work items", async () => {
    const draft = {
      id: "takeover-draft",
      projectId: "project-1",
      contractId: "contract-draft",
      contractVersionId: "version-draft",
      updatedAt: new Date("2026-07-20T01:00:00.000Z")
    };
    const supplement = {
      id: "takeover-supplement",
      projectId: "project-1",
      contractId: "contract-supplement",
      contractVersionId: "version-supplement",
      updatedAt: new Date("2026-07-20T02:00:00.000Z")
    };
    const prisma = {
      $transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> => run(prisma),
      $queryRaw:jest.fn().mockResolvedValue([]),
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([
          { projectId: "project-1", positionKey: "contract_staff" }
        ])
      },
      project: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: { isActive?: boolean } }) =>
          where?.isActive ? [{ id: "project-1" }] : [{ id: "project-1", name: "测试项目" }]
        )
      },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: {
        findMany: jest.fn().mockImplementation(({ where }: { where: Record<string, unknown> }) => {
          const statuses = (where.takeoverStatus as { in?: string[] })?.in ?? [];
          if (where.OR) return [];
          if (statuses.includes("draft")) return [draft];
          if (statuses.includes("needs_supplement")) return [supplement];
          return [];
        }),
        count: jest.fn()
      },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn() },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersion: {
        findMany: jest.fn().mockImplementation(({ where }: { where: Record<string, unknown> }) =>
          where.id
            ? [
                { id: "version-draft", amountCents: 10_000n },
                { id: "version-supplement", amountCents: 20_000n }
              ]
            : []
        )
      },
      contract: {
        findMany: jest.fn().mockImplementation(({ where }: { where: Record<string, unknown> }) =>
          where.id
            ? [
                {
                  id: "contract-draft",
                  code: null,
                  temporaryCode: "LS-001",
                  name: "历史合同草稿",
                  counterparty: "乙方一"
                },
                {
                  id: "contract-supplement",
                  code: null,
                  temporaryCode: "LS-002",
                  name: "待补充历史合同",
                  counterparty: "乙方二"
                }
              ]
            : []
        )
      }
    };
    const service = new MeService(prisma as never, {} as never);

    const result = await service.getWorkItems("user-1");

    expect(result.queues.drafts).toEqual([
      expect.objectContaining({
        id: "takeover:takeover-draft",
        businessCode: "LS-001",
        currentNode: "草稿填写",
        nextAction: "继续补录后提交复核"
      })
    ]);
    expect(result.queues.pending).toEqual([
      expect.objectContaining({
        id: "takeover:takeover-supplement",
        businessCode: "LS-002"
      })
    ]);
    expect(result.queues.blocked).toEqual([]);
    expect(result.approvalCenter.pendingApproval).toEqual([]);
    expect(result.queues.pending[0]).toMatchObject({ actionGroup: "supplement" });
    expect(result.groups).toEqual([
      expect.objectContaining({ key: "supplement", title: "待补资料", count: 1 })
    ]);
    const blockedCall = prisma.contractTakeover.findMany.mock.calls.find(
      ([input]) => input.where.historicalBalanceConfirmedAt === null
    );
    expect(blockedCall?.[0].where.takeoverStatus.in).toEqual(["confirmed"]);
    expect(blockedCall?.[0].where.takeoverStatus.in).not.toContain("draft");
    expect(blockedCall?.[0].where.takeoverStatus.in).not.toContain("pending_finance");
    expect(blockedCall?.[0].where.takeoverStatus.in).not.toContain("pending_review");
    expect(blockedCall?.[0].where.takeoverStatus.in).not.toContain("needs_supplement");
  });

  it("aggregates every owned draft domain and reports an exact truncated total without querying retired settlementDraft", async () => {
    const updatedAt = new Date("2026-07-20T08:00:00.000Z");
    const spotProcurementDrafts = Array.from({ length: 36 }, (_value, index) => ({
      id: `spot-${index}`,
      projectId: "project-1",
      code: `LXCG-DRAFT-${index}`,
      updatedAt: index === 0
        ? new Date("2026-01-01T00:00:00.000Z")
        : new Date(updatedAt.getTime() + index)
    }));
    const prisma = {
      $queryRaw:jest.fn().mockResolvedValue([]),
      contract: {
        findMany: jest.fn(({ where }: { where: Record<string, unknown> }) => Promise.resolve(
          where.ownerUserId
            ? [{ id: "contract-1", projectId: "project-1", code: null, temporaryCode: "HT-DRAFT-1", name: "合同草稿" }]
            : [{ id: "takeover-contract", code: null, temporaryCode: "LS-DRAFT-1", name: "接管草稿" }]
        ))
      },
      contractVersion: {
        findMany: jest.fn(({ where }: { where: Record<string, unknown> }) => Promise.resolve(
          where.contractId
            ? [{ id: "contract-version-1", contractId: "contract-1", amountCents: 100n, updatedAt }]
            : [{ id: "takeover-version", amountCents: 200n }]
        )),
        count: jest.fn().mockResolvedValue(1)
      },
      settlementDraft: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0)
      },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([{
          id: "takeover-1",
          projectId: "project-1",
          contractId: "takeover-contract",
          contractVersionId: "takeover-version",
          updatedAt
        }]),
        count: jest.fn().mockResolvedValue(1)
      },
      spotProcurement: {
        findMany: jest.fn().mockResolvedValue(spotProcurementDrafts),
        count: jest.fn().mockResolvedValue(36)
      },
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([{
          id: "spot-payment-1", projectId: "project-1", code: "LXFK-DRAFT-1",
          approvalAmountCents: 300n, updatedAt
        }]),
        count: jest.fn().mockResolvedValue(1)
      },
      contractBusinessTemplate: {
        findMany: jest.fn().mockResolvedValue([{ id: "template-1", code: "TPL-1", name: "材料合同模板" }])
      },
      contractBusinessTemplateVersion: {
        findMany: jest.fn().mockResolvedValue([{
          id: "template-version-1", templateId: "template-1", versionNo: 1, updatedAt
        }]),
        count: jest.fn().mockResolvedValue(1)
      },
      contractLayoutTemplate: { findMany: jest.fn().mockResolvedValue([]) },
      contractLayoutTemplateVersion: { findMany: jest.fn(), count: jest.fn() },
      standardClause: { findMany: jest.fn().mockResolvedValue([]) },
      standardClauseVersion: { findMany: jest.fn(), count: jest.fn() },
      settlementTemplate: { findMany: jest.fn().mockResolvedValue([]) },
      settlementTemplateVersion: { findMany: jest.fn(), count: jest.fn() }
    };
    const service = new MeService(prisma as never, {} as never) as unknown as {
      myDraftWorkItems(
        userId: string,
        contractProjectIds: string[],
        visibleProjectIds: string[],
        projectNames: ReadonlyMap<string, string>
      ): Promise<{ items: Array<{ id: string; businessType?: string; agingStatus?: string; targetPath?: string }>; total: number }>;
    };

    // Keep recent versus stale fixtures stable as the real calendar advances.
    const now = jest.spyOn(Date, "now").mockReturnValue(
      new Date("2026-07-21T08:00:00.000Z").getTime()
    );
    const result = await service.myDraftWorkItems(
      "user-1",
      ["project-1"],
      ["project-1"],
      new Map([["project-1", "测试项目"]])
    ).finally(() => now.mockRestore());

    expect(result.total).toBe(40);
    expect(result.items).toHaveLength(31);
    expect(result.items.filter((item) => item.agingStatus === "current")).toHaveLength(30);
    expect(result.items.filter((item) => item.agingStatus === "stale")).toHaveLength(1);
    expect(result.items).toContainEqual(expect.objectContaining({
      id: "spot-procurement-draft:spot-0",
      agingStatus: "stale"
    }));
    expect(prisma.contract.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ source: { not: "historical_takeover" } })
    }));
    expect(prisma.settlementDraft.findMany).not.toHaveBeenCalled();
    expect(prisma.settlementDraft.count).not.toHaveBeenCalled();
    expect(prisma.contractBusinessTemplateVersion.count).not.toHaveBeenCalled();
  });

  it("omits retired settlementDraft dead links and routes ordinary contract drafts to /合同工作台/:id?versionId=...", async () => {
    const updatedAt = new Date("2026-07-20T08:00:00.000Z");
    const emptyFindMany = jest.fn().mockResolvedValue([]);
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-ord-1", projectId: "proj-1", code: null, temporaryCode: "HT-TMP-1", name: "普通合同草稿" }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "cv-ord-1", contractId: "c-ord-1", amountCents: 100n, updatedAt }
        ])
      },
      settlementDraft: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "draft-with-code",
            projectId: "proj-1",
            code: "JS-2026-001",
            periodLabel: "2026年7月",
            updatedAt
          }
        ])
      },
      contractTakeover: { findMany: emptyFindMany },
      spotProcurement: { findMany: emptyFindMany },
      spotProcurementPayment: { findMany: emptyFindMany },
      contractBusinessTemplate: { findMany: emptyFindMany },
      contractBusinessTemplateVersion: { findMany: emptyFindMany },
      contractLayoutTemplate: { findMany: emptyFindMany },
      contractLayoutTemplateVersion: { findMany: emptyFindMany },
      standardClause: { findMany: emptyFindMany },
      standardClauseVersion: { findMany: emptyFindMany },
      settlementTemplate: { findMany: emptyFindMany },
      settlementTemplateVersion: { findMany: emptyFindMany }
    };
    const service = new MeService(prisma as never, {} as never) as unknown as {
      myDraftWorkItems(
        userId: string,
        contractProjectIds: string[],
        visibleProjectIds: string[],
        projectNames: ReadonlyMap<string, string>
      ): Promise<{ items: Array<{ id: string; targetPath: string }>; total: number }>;
    };

    const result = await service.myDraftWorkItems(
      "user-1",
      ["proj-1"],
      ["proj-1"],
      new Map([["proj-1", "测试项目"]])
    );

    expect(prisma.settlementDraft.findMany).not.toHaveBeenCalled();
    expect(result.items.map((item) => ({ id: item.id, targetPath: item.targetPath }))).toEqual([
      {
        id: "contract-draft:cv-ord-1",
        targetPath: "/合同工作台/c-ord-1?versionId=cv-ord-1"
      }
    ]);
  });

  it("includes user-owned ExpenseClaim and GeneralProcurement drafts in myDraftWorkItems even with no visible projects", async () => {
    const updatedAt = new Date("2026-07-20T09:00:00.000Z");
    const emptyFindMany = jest.fn().mockResolvedValue([]);
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      contract: { findMany: emptyFindMany },
      contractVersion: { findMany: emptyFindMany },
      settlementDraft: { findMany: emptyFindMany },
      contractTakeover: { findMany: emptyFindMany },
      spotProcurement: { findMany: emptyFindMany },
      spotProcurementPayment: { findMany: emptyFindMany },
      contractBusinessTemplate: { findMany: emptyFindMany },
      contractBusinessTemplateVersion: { findMany: emptyFindMany },
      contractLayoutTemplate: { findMany: emptyFindMany },
      contractLayoutTemplateVersion: { findMany: emptyFindMany },
      standardClause: { findMany: emptyFindMany },
      standardClauseVersion: { findMany: emptyFindMany },
      settlementTemplate: { findMany: emptyFindMany },
      settlementTemplateVersion: { findMany: emptyFindMany },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "project-ext", name: "二号工地" }])
      },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "claim-reimb-1",
            code: "BX-20260720-001",
            claimType: "reimbursement",
            generalProcurementId: null,
            projectId: null,
            reason: "出差高铁票报销",
            requestedAmountCents: 125_000n,
            applicantNameSnapshot: "普通员工甲",
            handledByNameSnapshot: "普通员工甲",
            payeeNameSnapshot: "普通员工甲",
            createdAt: updatedAt,
            updatedAt
          },
          {
            id: "claim-loan-1",
            code: "JK-20260720-002",
            claimType: "loan",
            generalProcurementId: null,
            projectId: "project-ext",
            reason: "工地临时备用金",
            requestedAmountCents: 300_000n,
            applicantNameSnapshot: "现场员乙",
            handledByNameSnapshot: "普通员工甲",
            payeeNameSnapshot: "现场员乙",
            createdAt: new Date(updatedAt.getTime() - 1000),
            updatedAt: new Date(updatedAt.getTime() - 1000)
          }
        ])
      },
      generalProcurement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "gp-1",
            code: "CG-20260720-001",
            projectId: null,
            reason: "办公耗材采购",
            requestedAmountCents: null,
            estimatedAmount: "860.5000",
            applicantNameSnapshot: "普通员工甲",
            createdAt: new Date(updatedAt.getTime() - 2000),
            updatedAt: new Date(updatedAt.getTime() - 2000)
          },
          {
            id: "gp-2",
            code: "CG-20260720-002",
            projectId: "project-ext",
            reason: "",
            requestedAmountCents: 0n,
            estimatedAmount: null,
            applicantNameSnapshot: "普通员工甲",
            createdAt: new Date(updatedAt.getTime() - 3000),
            updatedAt: new Date(updatedAt.getTime() - 3000)
          }
        ])
      }
    };
    const service = new MeService(prisma as never, {} as never) as unknown as {
      myDraftWorkItems(
        userId: string,
        contractProjectIds: string[],
        visibleProjectIds: string[],
        projectNames: ReadonlyMap<string, string>
      ): Promise<{ items: Array<Record<string, unknown>>; total: number }>;
    };

    const now = jest.spyOn(Date, "now").mockReturnValue(
      new Date("2026-07-21T09:00:00.000Z").getTime()
    );
    const result = await service.myDraftWorkItems(
      "employee-1",
      [],
      [],
      new Map()
    ).finally(() => now.mockRestore());

    expect(result.total).toBe(4);
    expect(result.items).toHaveLength(4);
    expect(prisma.expenseClaim.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        status: "draft",
        voidedAt: null,
        OR: [{ applicantUserId: "employee-1" }, { handledByUserId: "employee-1" }]
      }
    }));
    expect(prisma.generalProcurement.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        applicantUserId: "employee-1",
        status: "draft",
        closedAt: null
      }
    }));

    const byId = new Map(result.items.map((item) => [item.id, item]));
    expect(byId.get("expense-claim-draft:claim-reimb-1")).toMatchObject({
      type: "draft",
      businessType: "expense_claim",
      businessId: "claim-reimb-1",
      businessCode: "BX-20260720-001",
      title: "费用报销：出差高铁票报销",
      projectName: "公司日常",
      amountText: "¥1,250.00",
      currentNode: "费用报销草稿",
      nextAction: "继续填写费用",
      targetPath: "/费用与报销/claim-reimb-1",
      agingStatus: "current"
    });
    expect(byId.get("expense-claim-draft:claim-loan-1")).toMatchObject({
      type: "draft",
      businessType: "expense_claim",
      businessId: "claim-loan-1",
      title: "暂支备用金：工地临时备用金",
      projectName: "二号工地",
      projectId: "project-ext",
      amountText: "¥3,000.00",
      currentNode: "暂支备用金草稿",
      targetPath: "/费用与报销/claim-loan-1"
    });
    expect(byId.get("general-procurement-draft:gp-1")).toMatchObject({
      type: "draft",
      businessType: "general_procurement",
      businessId: "gp-1",
      businessCode: "CG-20260720-001",
      title: "综合采购申请：办公耗材采购",
      projectName: "公司日常",
      amountText: "¥860.50",
      currentNode: "综合采购草稿",
      nextAction: "继续填写采购",
      targetPath: "/综合采购申请/gp-1"
    });
    expect(byId.get("general-procurement-draft:gp-2")).toMatchObject({
      type: "draft",
      businessType: "general_procurement",
      businessId: "gp-2",
      title: "综合采购申请草稿",
      projectName: "二号工地",
      projectId: "project-ext",
      amountText: "—",
      currentNode: "综合采购草稿",
      targetPath: "/综合采购申请/gp-2"
    });
  });

  it("caches active delegator lookups across multiple approval instances in a single work-items read", async () => {
    const prisma = {
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "inst-1",
            businessType: "payment_request",
            businessId: "pay-1",
            flowType: "payment.approve",
            status: "in_progress",
            applicantUserId: "applicant-1",
            currentNodeIndex: 0,
            frozenNodes: [{ name: "财务主管", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [] }],
            updatedAt: new Date("2026-07-20T08:00:00.000Z")
          },
          {
            id: "inst-2",
            businessType: "payment_request",
            businessId: "pay-2",
            flowType: "payment.approve",
            status: "in_progress",
            applicantUserId: "applicant-1",
            currentNodeIndex: 0,
            frozenNodes: [{ name: "财务主管", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [] }],
            updatedAt: new Date("2026-07-20T09:00:00.000Z")
          }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pay-1", projectId: "project-1", contractId: "c-1", code: "FK-1", requestedAmountCents: 100n },
          { id: "pay-2", projectId: "project-1", contractId: "c-1", code: "FK-2", requestedAmountCents: 200n }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([{ id: "c-1", projectId: "project-1", code: "HT-1", temporaryCode: null, name: "合同A", counterparty: "乙", voidedAt: null }])
      },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", name: "测试项目" }]) },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "applicant-1", name: "申请人", isActive: true },
          { id: "delegatee", name: "受托人", isActive: true },
          { id: "delegator-1", name: "委托人", isActive: true }
        ])
      },
      approvalDelegation: {
        findMany: jest.fn().mockResolvedValue([{ fromUserId: "delegator-1" }])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ userId: "delegator-1", positionId: "pos-fd", projectId: null }])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }]) }
    };
    const service = new MeService(prisma as never, {} as never) as unknown as {
      approvalWorkItems(
        scopes: Array<{ projectId: string; roleKeys: string[] }>,
        userId: string,
        mode: "pending",
        evaluatedAt: Date,
        scope?: "contract"
      ): Promise<Array<{ id: string }>>;
    };
    // Call internal approvalWorkItems with contract scope avoided? Use general mocks empty.
    Object.assign(prisma, {
      generalProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundTransfer: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundAccountPrincipalReturn: { findMany: jest.fn().mockResolvedValue([]) },
      fundAccountTransaction: { findMany: jest.fn().mockResolvedValue([]) },
      fundTransfer: { findMany: jest.fn().mockResolvedValue([]) }
    });
    const items = await service.approvalWorkItems(
      [{ projectId: "project-1", roleKeys: ["employee"] }],
      "delegatee",
      "pending",
      new Date("2026-07-20T10:00:00.000Z"),
      "contract"
    );
    expect(items.map((item) => item.id)).toEqual(["approval:inst-1", "approval:inst-2"]);
    expect(prisma.approvalDelegation.findMany).toHaveBeenCalledTimes(1);
    // roleKeysForUserProject issues 2 userPosition queries (global + project) once and caches across both instances
    expect(prisma.userPosition.findMany).toHaveBeenCalledTimes(2);
  });

  it("keeps historical settlement progress in started items but removes it from live approval duties", async () => {
    const prisma = {
      $transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> => run(prisma),
      $queryRaw:jest.fn().mockResolvedValue([]),
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([
          { projectId: "project-1", positionKey: "project_manager" }
        ])
      },
      project: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: { isActive?: boolean } }) => {
          if (where?.isActive) return [{ id: "project-1" }];
          return [{ id: "project-1", name: "测试项目" }];
        })
      },
      position: { findMany: jest.fn() },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn() },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn() },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { applicantUserId?: string } }) => {
          if (where.applicantUserId && where.applicantUserId !== "applicant-1") return [];
          return [
            {
              id: "approval-1",
              businessType: "settlement",
              flowType: "settlement.approve",
              businessId: "settlement-1",
              status: "in_progress",
              currentNodeIndex: 0,
              frozenNodes: [{ name: "项目经理审批", roleKeys: ["project_manager"] }],
              applicantUserId: "applicant-1",
              createdAt: new Date("2026-07-07T08:00:00.000Z"),
              updatedAt: new Date("2026-07-07T08:00:00.000Z")
            }
          ];
        })
      },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-1",
            projectId: "project-1",
            contractId: "contract-1",
            code: "JS-001",
            periodLabel: "2026-07",
            amountCents: 100000n
          }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-1",
            projectId: "project-1",
            code: "HT-001",
            temporaryCode: null,
            name: "测试合同",
            counterparty: "测试供应商"
          }
        ])
      }
    };
    const service = new MeService(prisma as never, {} as never);

    const result = await service.getWorkItems("user-1");

    expect(result.queues.pending).toEqual([]);
    expect(result.approvalCenter.pendingApproval).toEqual([]);

    const applicantHistory = await service.getWorkItems("applicant-1");
    expect(applicantHistory.queues.started).toEqual([
      expect.objectContaining({ id: "approval:approval-1", businessId: "settlement-1",
        targetPath: "/结算管理/JS-001", nextAction: "查看审批进度", canHandle: false })
    ]);
  });

  it("returns pending approval work items accepted through standing delegation", async () => {
    const prisma = {
      $transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> => run(prisma),
      $queryRaw:jest.fn().mockResolvedValue([]),
      userPosition: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { userId: string; projectId?: unknown } }) => {
          if (where.userId === "delegator-1" && where.projectId === "project-1") {
            return [{ projectId: "project-1", positionId: "position-pm" }];
          }
          return [];
        })
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([])
      },
      project: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: { isActive?: boolean } }) => {
          if (where?.isActive) return [{ id: "project-1" }];
          return [{ id: "project-1", name: "测试项目" }];
        })
      },
      position: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { id: { in: string[] } } }) => {
          if (where.id.in.includes("position-pm")) {
            return [{ id: "position-pm", key: "project_manager" }];
          }
          return [];
        })
      },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn() },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn() },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: {
        findMany: jest.fn().mockResolvedValue([{ fromUserId: "delegator-1" }])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "delegator-1", isActive: true },
          { id: "delegatee-1", isActive: true }
        ])
      },
      approvalInstance: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { applicantUserId?: string } }) => {
          if (where.applicantUserId) {
            return [
              {
                id: "approval-started",
                businessType: "settlement",
                businessId: "settlement-1",
                status: "in_progress",
                currentNodeIndex: 0,
                frozenNodes: [{ name: "项目经理审批", roleKeys: ["project_manager"] }],
                applicantUserId: "delegatee-1",
                createdAt: new Date("2026-07-07T08:00:00.000Z"),
                updatedAt: new Date("2026-07-07T08:00:00.000Z")
              }
            ];
          }
          return [
            {
              id: "approval-1",
              businessType: "settlement",
              businessId: "settlement-1",
              status: "in_progress",
              currentNodeIndex: 0,
              frozenNodes: [{ name: "项目经理审批", roleKeys: ["project_manager"] }],
              applicantUserId: "applicant-1",
              createdAt: new Date("2026-07-07T08:00:00.000Z"),
              updatedAt: new Date("2026-07-07T08:00:00.000Z")
            }
          ];
        })
      },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-1",
            projectId: "project-1",
            contractId: "contract-1",
            code: "JS-001",
            periodLabel: "2026-07",
            amountCents: 100000n
          }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-1",
            projectId: "project-1",
            code: "HT-001",
            temporaryCode: null,
            name: "测试合同",
            counterparty: "测试供应商"
          }
        ])
      }
    };
    const service = new MeService(prisma as never, {} as never);

    const reminderLookup = prisma.approvalActionLog.findMany.mockImplementation(({ where }) => where.action === "remind"
      ? [
        { id: "reminder-for-other", createdAt: new Date(), approvalInstanceId: "approval-1", metadata: { kind: "sms_request", recipientIds: ["other"], dutyIndexes: [0] } },
        { id: "reminder-for-me", createdAt: new Date(), approvalInstanceId: "approval-1", metadata: { kind: "sms_request", recipientIds: ["delegatee-1"], dutyIndexes: [0] } }
      ]
      : []
    );
    const notices = await service.getWorkItemNotices("delegatee-1", 0);
    const result = await service.getWorkItems("delegatee-1");

    expect(notices.queues.pending).toContainEqual(
      expect.objectContaining({
        id: "approval:approval-1",
        reminderId: "reminder-for-me",
        type: "approval",
        projectName: "测试项目",
        businessCode: "JS-001",
        currentNode: "项目经理审批"
      })
    );
    expect(reminderLookup).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      approvalInstanceId: { in: ["approval-1"] }, action: "remind"
    }) }));
    expect(result.approvalCenter.pendingApproval[0].id).toBe("approval:approval-1");
    expect(result.approvalCenter).not.toHaveProperty("delegatedToMe");
    expect(result.approvalCenter.startedByMe[0].id).toBe("approval:approval-started");
    expect(prisma.approvalDelegation.findMany).toHaveBeenCalledTimes(2);
    // 同一次审批中心读取共用一个评估时间，委托有效期不因多次查询漂移。
    expect(prisma.approvalDelegation.findMany.mock.calls.some(call =>
      call[0].where.startsAt.lte.getTime() === new Date(result.generatedAt).getTime())).toBe(true);

    prisma.user.findMany.mockResolvedValue([
      { id: "delegator-1", isActive: false },
      { id: "delegatee-1", isActive: true }
    ]);
    const inactiveDelegatorResult = await service.getWorkItems("delegatee-1");
    expect(inactiveDelegatorResult.approvalCenter.pendingApproval).toEqual([]);
    expect(inactiveDelegatorResult.approvalCenter).not.toHaveProperty("delegatedToMe");
  });

  it("counts standing delegation only while both users are active", async () => {
    const userFindMany = jest.fn().mockResolvedValue([
      { id: "delegator-1", isActive: true },
      { id: "delegatee-1", isActive: true }
    ]);
    const prisma = {
      $queryRaw:jest.fn().mockResolvedValue([]),
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            businessType: "settlement",
            businessId: "settlement-1",
            currentNodeIndex: 0,
            frozenNodes: [{ roleKeys: ["project_manager"] }]
          }
        ])
      },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: {
        findMany: jest.fn().mockResolvedValue([{ id: "settlement-1", projectId: "project-1" }])
      },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: {
        findMany: jest.fn().mockResolvedValue([{ fromUserId: "delegator-1" }])
      },
      user: { findMany: userFindMany },
      userPosition: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { projectId: unknown } }) =>
          where.projectId === "project-1"
            ? [{ projectId: "project-1", positionId: "position-pm" }]
            : []
        )
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "position-pm", key: "project_manager" }])
      }
    };
    const service = new MeService(prisma as never, {} as never) as unknown as {
      countApprovalTodos(
        scopes: Array<{ projectId: string; roleKeys: string[] }>,
        userId: string
      ): Promise<{ settlement: number; total: number }>;
    };
    const scopes = [{ projectId: "project-1", roleKeys: ["budget_director"] }];

    await expect(service.countApprovalTodos(scopes, "delegatee-1")).resolves.toMatchObject({
      settlement: 1,
      total: 1
    });

    userFindMany.mockResolvedValue([
      { id: "delegator-1", isActive: false },
      { id: "delegatee-1", isActive: true }
    ]);
    await expect(service.countApprovalTodos(scopes, "delegatee-1")).resolves.toMatchObject({
      settlement: 0,
      total: 0
    });
  });

  it("待办中心对受治理节点要求冻结候选仍在当前岗位", async () => {
    const prisma = {
      $queryRaw:jest.fn().mockResolvedValue([]),
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([{
          businessType: "settlement",
          businessId: "settlement-1",
          currentNodeIndex: 0,
          frozenNodes: [{
            roleKeys: ["finance_director"],
            candidateUserIdsByRole: { finance_director: ["finance-director-1"] },
            candidateUserIds: ["finance-director-1"]
          }]
        }])
      },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: {
        findMany: jest.fn().mockResolvedValue([{ id: "settlement-1", projectId: "project-1" }])
      },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new MeService(prisma as never, {} as never) as unknown as {
      countApprovalTodos(
        scopes: Array<{ projectId: string; roleKeys: string[] }>,
        userId: string
      ): Promise<{ settlement: number; total: number }>;
    };

    await expect(service.countApprovalTodos(
      [{ projectId: "project-1", roleKeys: [] }],
      "finance-director-1"
    )).resolves.toMatchObject({ settlement: 0, total: 0 });

    await expect(service.countApprovalTodos(
      [{ projectId: "project-1", roleKeys: ["finance_director"] }],
      "finance-director-2"
    )).resolves.toMatchObject({ settlement: 0, total: 0 });
  });

  it.each([
    ["节点指派", "assigned-1", true],
    ["常驻委托", "delegatee-1", false]
  ] as const)("待办中心按受治理冻结事实接受%s", async (_label, actorUserId, usesAssignment) => {
    const node = {
      roleKeys: ["finance_director"],
      candidateUserIdsByRole: { finance_director: ["finance-director-1"] },
      candidateUserIds: ["finance-director-1"],
      ...(usesAssignment
        ? {
            assignments: [{
              kind: "transfer",
              fromUserId: "finance-director-1",
              fromRoleKey: "finance_director",
              toUserId: "assigned-1"
            }]
          }
        : {})
    };
    const prisma = {
      $queryRaw:jest.fn().mockResolvedValue([]),
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([{
          businessType: "payment_request",
          businessId: "payment-1",
          currentNodeIndex: 0,
          frozenNodes: [node]
        }])
      },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([{ id: "payment-1", projectId: "project-1" }])
      },
      projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: {
        findMany: jest.fn().mockResolvedValue(
          usesAssignment ? [] : [{ fromUserId: "finance-director-1" }]
        )
      },
      user: {
        findMany: jest.fn().mockResolvedValue(
          usesAssignment
            ? []
            : [
                { id: "finance-director-1", isActive: true },
                { id: "delegatee-1", isActive: true }
              ]
        )
      },
      userPosition: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { userId: string } }) =>
          Promise.resolve(
            where.userId === "finance-director-1"
              ? [{ positionId: "finance-director-position" }]
              : []
          )
        )
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "finance-director-position", key: "finance_director" }
        ])
      }
    };
    const service = new MeService(prisma as never, {} as never) as unknown as {
      countApprovalTodos(
        scopes: Array<{ projectId: string; roleKeys: string[] }>,
        userId: string
      ): Promise<{ payment: number; total: number }>;
    };

    await expect(service.countApprovalTodos(
      [{ projectId: "project-1", roleKeys: [] }],
      actorUserId
    )).resolves.toMatchObject({ payment: 1, total: 1 });
  });

  it("shows remaining approved amount for partially paid execution work items", async () => {
    const payment = {
      id: "payment-1", status: "partially_paid", paymentSubjectType: "our_company",
      sourceType: "contract_due", contractId: "contract-1", contractVersionId: "version-1",
      projectId: "project-1", code: "FK-001", requestedAmountCents: 8000000n,
      approvedAmountCents: 5000000n, paidAmountCents: 2000000n,
      updatedAt: new Date("2026-07-07T08:00:00.000Z")
    };
    const approvedRound:Record<string,unknown>={id:"round-1",businessType:"payment_request",businessId:"payment-1",flowType:"payment.approve",status:"approved",createdAt:new Date("2026-07-07T07:00:00Z"),updatedAt:new Date("2026-07-07T07:00:00Z")};
    const prisma = {
      $transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> => run(prisma),
      $queryRaw:jest.fn().mockResolvedValue([]),
      user: { findUnique: jest.fn().mockResolvedValue({ id: "user-finance", isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{positionId:"company-finance",projectId:null}]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([])
      },
      project: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: { isActive?: boolean } }) => {
          if (where?.isActive) return [{ id: "project-1" }];
          return [{ id: "project-1", name: "测试项目" }];
        })
      },
      position: { findMany: jest.fn().mockResolvedValue([{id:"company-finance",key:"finance_staff"}]) },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn() },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([payment]),
        findUnique: jest.fn().mockResolvedValue(payment),
        count: jest.fn()
      },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findMany:jest.fn(async({where={},orderBy,take}:{where?:Record<string,unknown>;orderBy?:Record<string,string>;take?:number}={})=>{
          const selected=Object.entries(where).every(([field,value])=>{
            if(value && typeof value==="object" && "in" in value && Array.isArray(value.in))return value.in.includes(approvedRound[field]);
            if(value instanceof Date)return approvedRound[field] instanceof Date && (approvedRound[field] as Date).getTime()===value.getTime();
            return approvedRound[field]===value;
          })?[approvedRound]:[];
          if(orderBy){
            const [field,direction]=Object.entries(orderBy)[0];
            if(!["createdAt","updatedAt"].includes(field)||!["asc","desc"].includes(direction))throw new Error("Unsupported Me fixture round ordering");
            selected.sort((a,b)=>{
              const left=a[field],right=b[field];
              if(!(left instanceof Date)||!(right instanceof Date))throw new Error("Me fixture round timestamps must be real dates");
              return (left.getTime()-right.getTime())*(direction==="desc"?-1:1);
            });
          }
          return take===undefined?selected:selected.slice(0,take);
        }),
        findFirst:jest.fn().mockResolvedValue(approvedRound)
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue({id:"version-1",contractId:"contract-1",status:"active",signingSubjectType:"our_company",companyEntityIdSnapshot:"company-1",companyEntityNameSnapshot:"测试公司",companyEntityCreditCodeSnapshot:"SYNTHETIC-COMPANY-1"})
      },
      paymentExecution: {findMany:jest.fn().mockResolvedValue([])},
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new MeService(prisma as never, {} as never);

    const principalItems: WorkItem[] = [
      {
        id: "principal-return-review:round:0", type: "approval", title: "本金归还", projectName: "测试项目",
        businessType: "registered_principal_return", businessCode: "垫资本金归还", businessId: "review", amountText: "¥2.1001",
        currentNode: "财务审批", stayedText: "", nextAction: "处理当前审批", targetPath: "/垫资本金归还/review", tone: "warning",
      },
      {
        id: "principal-return-pay:part", type: "payment_execution", title: "本金归还", projectName: "公司日常",
        businessType: "registered_principal_return", businessCode: "垫资本金归还", businessId: "part", amountText: "待归还 ¥1.0001",
        currentNode: "登记实际归还", stayedText: "", nextAction: "登记实付", targetPath: "/垫资本金归还/part", tone: "warning",
      },
    ];
    const projection = jest.spyOn(principalReturnProjection, "principalReturnWorkItems").mockImplementation(
      async (_prisma, actorId, mode) => actorId === "user-finance" && mode === "pending" ? principalItems : [],
    );
    try {
      const result = await service.getWorkItems("user-finance");
      const onlyPrincipal = (item: WorkItem) => item.businessType === "registered_principal_return";
      expect(result.queues.pending.filter(onlyPrincipal)).toEqual(principalItems);
      expect(result.approvalCenter.pendingApproval.filter(onlyPrincipal)).toEqual([principalItems[0]]);
      expect((await service.getFundsPendingWorkItems("user-finance")).filter(onlyPrincipal)).toEqual(principalItems);
      expect((await service.getContractPendingWorkItems("user-finance")).filter(onlyPrincipal)).toEqual([]);
      expect(result.queues.pending).toContainEqual(
        expect.objectContaining({
          id: "payment-execution:payment-1",
          type: "payment_execution",
          businessCode: "FK-001",
          amountText: "¥30,000.00"
        })
      );
    } finally {
      projection.mockRestore();
    }
  });

  it("shows approved spot-payment execution work items to project finance", async () => {
    const prisma = {
      $queryRaw:jest.fn().mockResolvedValue([{projectId:"project-1",userId:"finance",roleKey:"finance_staff",userIsActive:true}]),
      spotProcurement:{findUnique:jest.fn().mockResolvedValue({currentVersionId:"version",status:"approved_in_progress",projectId:"project-1"})},
      spotProcurementVersion:{findUnique:jest.fn().mockResolvedValue({id:"version",procurementId:"procurement",status:"approved"})},
      spotProcurementDiscrepancy:{findFirst:jest.fn().mockResolvedValue(null)},
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "spot-payment-1",
            projectId: "project-1",
            code: "LXCG-001-V1-P001",
            procurementId:"procurement",procurementVersionId:"version",status:"approved_pending_payment",
            companyPaymentAmountCents:410000n,canceledCompanyPaymentAmountCents:0n,
            paidAmountCents: 0n,
            updatedAt: new Date("2026-07-21T08:00:00.000Z")
          }
        ])
      }
    };
    const service = new MeService(prisma as never, {} as never,undefined,undefined,{isEnabled:()=>true} as never) as unknown as {
      spotPaymentExecutionWorkItems(
        userId:string,
        projectIds: string[],
        projectNames: ReadonlyMap<string, string>
      ): Promise<WorkItem[]>;
    };

    await expect(service.spotPaymentExecutionWorkItems(
      "finance",["project-1"],
      new Map([["project-1", "测试项目"]])
    )).resolves.toEqual([
      expect.objectContaining({
        id: "spot-payment-execution:spot-payment-1",
        title: "登记零星材料实付与凭证",
        amountText: "¥4,100.00",
        targetPath: "/零星材料付款/spot-payment-1?tab=current"
      })
    ]);
    prisma.spotProcurementDiscrepancy.findFirst.mockResolvedValue({id:"pending-discrepancy"});
    await expect(service.spotPaymentExecutionWorkItems("finance",["project-1"],new Map())).resolves.toEqual([]);
    prisma.$queryRaw.mockResolvedValue([]);
    await expect(service.spotPaymentExecutionWorkItems("removed",["project-1"],new Map())).resolves.toEqual([]);
    expect(prisma.spotProcurementPayment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ["approved_pending_payment", "partially_paid"] }
        })
      })
    );
  });

  it("routes missing historical payment vouchers to finance without granting takeover resubmission", async () => {
    const missingPaymentVoucher = {
      id: "takeover-payment-voucher-1",
      projectId: "project-1",
      contractId: "contract-1",
      contractVersionId: "version-1",
      historicalApprovalPendingPaymentCents: 0n,
      historicalApprovedPendingPaymentCents: 0n,
      historicalPaidCents: 30_000n,
      historicalProxyPaidCents: 0n,
      historicalAdvancePaidCents: 0n,
      historicalRetentionWithheldCents: 0n,
      otherConfirmedOccupancyCents: 0n,
      updatedAt: new Date("2026-07-21T08:00:00.000Z")
    };
    const prisma = {
      $transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> => run(prisma),
      $queryRaw:jest.fn().mockResolvedValue([]),
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ projectId: "project-1", positionKey: "finance_director" }])
      },
      project: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: { isActive?: boolean } }) =>
          where?.isActive ? [{ id: "project-1" }] : [{ id: "project-1", name: "测试项目" }]
        )
      },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { takeoverStatus?: { in?: string[] } } }) => {
          const statuses = where.takeoverStatus?.in ?? [];
          return statuses.length === 1 && statuses[0] === "needs_supplement"
            ? [missingPaymentVoucher]
            : [];
        }),
        count: jest.fn()
      },
      archiveRecord: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn() },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([{ id: "version-1", amountCents: 100_000n }])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "contract-1", code: "HT-001", temporaryCode: null, name: "历史材料合同", counterparty: "供应商" }
        ])
      }
    };
    const service = new MeService(prisma as never, {} as never);

    const result = await service.getWorkItems("finance-user");

    expect(result.queues.pending).toContainEqual(expect.objectContaining({
      id: "takeover-payment-evidence:takeover-payment-voucher-1",
      type: "contract_takeover",
      currentNode: "补充历史付款凭证",
      nextAction: "上传后请通知合同岗核对并重新提交复核"
    }));
    expect(prisma.archiveRecord.findMany).toHaveBeenCalledWith({
      where: {
        businessType: "contract_takeover",
        businessId: { in: ["takeover-payment-voucher-1"] },
        departmentScope: "historical_payment_voucher"
      },
      select: { businessId: true }
    });
  });

  it("returns no workbench cards when the user has no relevant business permission", async () => {
    const prisma = {
      $transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> => run(prisma),
      $queryRaw:jest.fn().mockResolvedValue([]),
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ projectId: "project-1", positionKey: "employee" }])
      },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1" }]) },
      position: { findMany: jest.fn() },
      contractTakeover: { count: jest.fn() },
      approvalInstance: { findMany: jest.fn() },
      contractVersion: { findMany: jest.fn() },
      contract: { findMany: jest.fn() },
      settlement: { findMany: jest.fn() },
      paymentRequest: { findMany: jest.fn(), count: jest.fn() }
    };
    const service = new MeService(prisma as never, {} as never);

    const summary = await service.getWorkbenchSummary("user-1");

    expect(summary.cards).toEqual([]);
    expect(prisma.contractTakeover.count).not.toHaveBeenCalled();
    expect(prisma.approvalInstance.findMany).not.toHaveBeenCalled();
  });

  it("returns spot procurement and payment approvals with their frozen business ids and no delegated todo", async () => {
    const createdAt = new Date("2026-07-17T01:00:00.000Z");
    const instances = [
      {
        id: "approval-spot-version",
        businessType: "spot_procurement_version",
        businessId: "spot-version-1",
        status: "approval_pending",
        currentNodeIndex: 0,
        frozenNodes: [
          {
            name: "项目经理审批",
            roleKeys: ["project_manager"],
            assignments: [{ fromRoleKey: "project_manager", toUserId: "manager-1" }]
          }
        ],
        applicantUserId: "applicant-manager",
        createdAt,
        updatedAt: createdAt
      },
      {
        id: "approval-spot-payment",
        businessType: "spot_procurement_payment",
        businessId: "spot-payment-1",
        status: "approval_pending",
        currentNodeIndex: 0,
        frozenNodes: [
          {
            name: "项目经理审批",
            roleKeys: ["project_manager"],
            assignments: [{ fromRoleKey: "project_manager", toUserId: "manager-1" }]
          }
        ],
        applicantUserId: "applicant-manager",
        createdAt,
        updatedAt: createdAt
      }
    ];
    const prisma = {
      $queryRaw:jest.fn().mockResolvedValue([]),
      approvalInstance: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { id?: unknown } }) =>
          where.id ? instances : instances
        )
      },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "log-spot-payment",
            approvalInstanceId: "approval-spot-payment",
            action: "approve",
            createdAt
          }
        ])
      },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "spot-version-1",
            procurementId: "spot-procurement-1",
            totalAmountCents: 123_400n,
            supplierNameSnapshot: "甲材料店"
          }
        ])
      },
      spotProcurement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "spot-procurement-1",
            projectId: "project-1",
            code: "LXCG-001",
            supplierNameSnapshot: "甲材料店"
          }
        ])
      },
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "spot-payment-1",
            projectId: "project-1",
            procurementId: "spot-procurement-1",
            code: "LXFK-001",
            settlementAmountCents: 120_000n,
            payeeNameSnapshot: "甲材料店"
          }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "project-1", name: "一号项目" }])
      },
      approvalDelegation: { findMany: jest.fn() }
    };
    const service = new MeService(prisma as never, {} as never) as unknown as {
      approvalWorkItems(
        scopes: Array<{ projectId: string; roleKeys: string[] }>,
        userId: string,
        mode: "pending" | "started" | "delegated",
        evaluatedAt: Date
      ): Promise<Array<Record<string, unknown>>>;
      handledApprovalWorkItems(
        scopes: Array<{ projectId: string; roleKeys: string[] }>,
        userId: string
      ): Promise<Array<Record<string, unknown>>>;
      countApprovalTodos(
        scopes: Array<{ projectId: string; roleKeys: string[] }>,
        userId: string
      ): Promise<Record<string, number>>;
    };
    const scopes = [{ projectId: "project-1", roleKeys: ["project_manager"] }];

    const pending = await service.approvalWorkItems(scopes, "manager-1", "pending", createdAt);
    const started = await service.approvalWorkItems(
      scopes,
      "applicant-manager",
      "started",
      createdAt
    );
    const delegated = await service.approvalWorkItems(scopes, "manager-1", "delegated", createdAt);
    const handled = await service.handledApprovalWorkItems(scopes, "manager-1");
    const counts = await service.countApprovalTodos(scopes, "manager-1");
    const applicantPending = await service.approvalWorkItems(
      scopes,
      "applicant-manager",
      "pending",
      createdAt
    );
    const applicantCounts = await service.countApprovalTodos(scopes, "applicant-manager");
    instances[1].applicantUserId = "chairman-1";
    instances[1].frozenNodes = [
      {
        name: "董事长/总经理审批",
        roleKeys: ["chairman", "general_manager"],
        assignments: []
      }
    ];
    const leaderScopes = [{ projectId: "project-1", roleKeys: ["chairman"] }];
    const leaderSelfReviewPending = await service.approvalWorkItems(
      leaderScopes,
      "chairman-1",
      "pending",
      createdAt
    );

    expect(pending).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          businessType: "spot_procurement_version",
          businessId: "spot-version-1",
          businessCode: "LXCG-001",
          title: "零星采购审批：LXCG-001",
          amountText: "¥1,234.00",
          targetPath: "/零星采购/spot-procurement-1"
        }),
        expect.objectContaining({
          businessType: "spot_procurement_payment",
          businessId: "spot-payment-1",
          businessCode: "LXFK-001",
          title: "零星材料付款审批：甲材料店",
          amountText: "¥1,200.00",
          targetPath: "/零星材料付款/spot-payment-1"
        })
      ])
    );
    expect(started).toHaveLength(2);
    expect(delegated).toEqual([]);
    expect(handled).toEqual([
      expect.objectContaining({
        businessType: "spot_procurement_payment",
        businessId: "spot-payment-1",
        projectId: "project-1",
        targetPath: "/零星材料付款/spot-payment-1"
      })
    ]);
    expect(counts).toMatchObject({ spotProcurement: 1, spotPayment: 1, total: 2 });
    expect(applicantPending).toHaveLength(2);
    expect(applicantCounts).toMatchObject({
      spotProcurement: 1,
      spotPayment: 1,
      total: 2
    });
    expect(leaderSelfReviewPending).toEqual([
      expect.objectContaining({
        businessType: "spot_procurement_payment",
        businessId: "spot-payment-1"
      })
    ]);
    expect(prisma.approvalDelegation.findMany).not.toHaveBeenCalled();
    expect(prisma.approvalInstance.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [
            expect.objectContaining({ status: "in_progress" }),
            expect.objectContaining({ status: "approval_pending" })
          ]
        }
      })
    );
  });

  it("summarizes a spot-only approval queue and links to the Chinese workbench", async () => {
    const prisma = {
      $transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> => run(prisma),
      $queryRaw:jest.fn().mockResolvedValue([]),
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([
          { projectId: "project-1", positionKey: "material_director" }
        ])
      },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1" }]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            businessType: "spot_procurement_version",
            businessId: "spot-version-1",
            currentNodeIndex: 0,
            frozenNodes: [{ roleKeys: ["material_director"] }]
          }
        ])
      },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn() },
      projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "spot-version-1", procurementId: "spot-procurement-1" }
        ])
      },
      spotProcurement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "spot-procurement-1", projectId: "project-1" }
        ])
      },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: { findMany: jest.fn() },
      contractTakeover: { count: jest.fn().mockResolvedValue(0) }
    };
    const service = new MeService(prisma as never, {} as never);

    const result = await service.getWorkbenchSummary("material-director-1");

    expect(result.cards).toEqual([
      expect.objectContaining({
        id: "approval_todo",
        count: 1,
        description: "合同 0 · 结算 0 · 付款 0 · 支出 0 · 零星采购 1 · 零星付款 0",
        targetPath: "/零星采购工作台"
      }),
      expect.objectContaining({
        id: "payment_blocked",
        count: 0,
        targetPath: "/付款工作台"
      })
    ]);
    expect(prisma.approvalDelegation.findMany).not.toHaveBeenCalled();
  });

  it("shows the project manager parallel duty before the materials supervisor has acted", async () => {
    const prisma = {
      $transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> => run(prisma),
      $queryRaw:jest.fn().mockResolvedValue([]),
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([
          { projectId: "project-1", positionKey: "project_manager" }
        ])
      },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1" }]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            businessType: "spot_procurement_version",
            businessId: "spot-version-1",
            currentNodeIndex: 0,
            frozenNodes: [
              { mode: "any", roleKeys: ["material_director"], protocolVersion: 1, executionMode: "parallel" },
              { mode: "any", roleKeys: ["project_manager"], protocolVersion: 1, executionMode: "parallel" }
            ]
          }
        ])
      },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn() },
      projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "spot-version-1", procurementId: "spot-procurement-1" }
        ])
      },
      spotProcurement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "spot-procurement-1", projectId: "project-1" }
        ])
      },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: { findMany: jest.fn() },
      contractTakeover: { count: jest.fn() }
    };
    const service = new MeService(prisma as never, {} as never);

    const result = await service.getWorkbenchSummary("manager-1");

    expect(result.cards).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "approval_todo",
        count: 1,
        description: "合同 0 · 结算 0 · 付款 0 · 支出 0 · 零星采购 1 · 零星付款 0",
        targetPath: "/零星采购工作台"
      })
    ]));
    expect(prisma.approvalDelegation.findMany).not.toHaveBeenCalled();
  });

  it("shows only the currently delegated parallel duty and closes it after either person acts", async () => {
    const prisma = {
      $transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> => run(prisma),
      $queryRaw: jest.fn(async (query: {strings: readonly string[]; values: readonly unknown[]}) => query.strings.join("").includes('FROM "ApprovalDelegation"') ? (query.values.includes("flow-1:1") ? [{id:"mandate",fromUserId:"original",toUserId:"delegate"}] : []) : query.strings.join("").includes("WITH members") ? [{projectId:"project-1",userId:"original",roleKey:"project_manager",userIsActive:true}] : []),
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([
          { projectId: "project-1", positionKey: "employee" }
        ])
      },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1" }]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "flow-1", status: "approval_pending", applicantUserId: "applicant",
            businessType: "spot_procurement_version",
            businessId: "spot-version-1",
            currentNodeIndex: 0,
            frozenNodes: [
              { mode: "any", roleKeys: ["material_director"], protocolVersion: 1, executionMode: "parallel" },
              { mode: "any", roleKeys: ["project_manager"], protocolVersion: 1, executionMode: "parallel" }
            ]
          }
        ])
      },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn() },
      projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "spot-version-1", procurementId: "spot-procurement-1" }
        ])
      },
      spotProcurement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "spot-procurement-1", projectId: "project-1" }
        ])
      },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: { findMany: jest.fn(), findFirst: jest.fn().mockResolvedValue({id:"mandate"}) },
      contractTakeover: { count: jest.fn() }
    };
    const service = new MeService(prisma as never, {} as never);

    const result = await service.getWorkbenchSummary("delegate");

    expect(result.cards).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "approval_todo",
        count: 1,
        description: "合同 0 · 结算 0 · 付款 0 · 支出 0 · 零星采购 1 · 零星付款 0",
        targetPath: "/零星采购工作台"
      })
    ]));
    prisma.approvalInstance.findMany.mockResolvedValue([]);
    const after = await service.getWorkbenchSummary("delegate");
    expect(after.cards.find(card=>card.id==="approval_todo")?.count).toBe(0);
  });

  it("独立催办复用当前业务待办，无对应项时只出现于近期提示且保持正常分页计数", async () => {
    const time = new Date();
    const base = { projectName: "合成项目", businessCode: "JS-1", title: "结算归档", currentNodeName: "确认归档", remindedAt: time };
    const service = new MeService({} as never, {} as never, undefined, {
      recentPendingReminders: jest.fn().mockResolvedValue([
        { ...base, id: "independent:settlement_archive:settlement-1", businessId: "settlement-1", kind: "settlement_archive", reminderId: "matched" },
        { ...base, id: "independent:no_invoice:source-1", businessId: "source-1", kind: "no_invoice", reminderId: "recent-only",
          remindedAt: new Date(time.getTime() + 1) }
      ])
    } as never);
    jest.spyOn(service as never, "loadProjectRoleScopes" as never).mockResolvedValue([] as never);
    jest.spyOn(service as never, "collectCurrentPending" as never).mockResolvedValue([{
      id: "settlement-archive:settlement-1", businessId: "settlement-1", businessType: "settlement",
      targetPath: "/结算管理/JS-1", type: "archive"
    }] as never);
    const result = await service.getWorkItemNotices("reviewer", 0);
    expect(result.queueMeta.pending.total).toBe(1);
    expect(result.queues.pending).toEqual([expect.objectContaining({ reminderId: "matched", targetPath: "/结算管理/JS-1" })]);
    expect(result.recentNotices).toEqual([
      expect.objectContaining({ reminderId: "recent-only", targetPath: "/审批中心?review=independent%3Ano_invoice%3Asource-1" }),
      expect.objectContaining({ reminderId: "matched", targetPath: "/结算管理/JS-1" })
    ]);
  });

  it("待我审批列表批量联查站内催办并返回催办人、时间与留言（无 N+1）", async () => {
    const remindedAt = new Date();
    const approvalLogFindMany = jest.fn().mockResolvedValue([
      {
        id: "in-app-1",
        approvalInstanceId: "inst-1",
        actorUserId: "u-boss",
        comment: "请加急审批",
        metadata: { kind: "in_app_request", channel: "in_app", recipientIds: ["reviewer"], dutyIndexes: [0], note: "请加急审批" },
        createdAt: remindedAt
      }
    ]);
    const userFindMany = jest.fn().mockResolvedValue([{ id: "u-boss", name: "王总" }]);
    const prisma = {
      approvalActionLog: { findMany: approvalLogFindMany },
      user: { findMany: userFindMany, findUnique: jest.fn().mockResolvedValue({ name: "审核人" }) },
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const independentApprovals = {
      recentPendingReminders: jest.fn().mockResolvedValue([
        {
          id: "independent:settlement_archive:s-1",
          businessId: "s-1",
          kind: "settlement_archive",
          reminderId: "ind-in-app-1",
          remindedAt,
          title: "结算归档确认",
          currentNodeName: "确认归档",
          businessCode: "JS-1",
          projectName: "测试项目",
          channel: "in_app",
          actorName: "李合同",
          note: "归档资料已齐"
        }
      ])
    };
    const service = new MeService(prisma as never, {} as never, undefined, independentApprovals as never);
    jest.spyOn(service as never, "loadProjectRoleScopes" as never).mockResolvedValue([] as never);
    jest.spyOn(service as never, "projectNames" as never).mockResolvedValue(new Map() as never);
    jest.spyOn(service as never, "contractV2LifecycleWorkItems" as never).mockResolvedValue({ pending: [], blocked: [] } as never);
    jest.spyOn(service as never, "collectCurrentPending" as never).mockResolvedValue([
      {
        id: "approval:inst-1",
        type: "approval",
        title: "付款审批",
        projectName: "测试项目",
        businessCode: "FK-1",
        businessType: "payment_request",
        businessId: "pay-1",
        amountText: "¥1,000.00",
        currentNode: "财务主管",
        stayedText: "1小时",
        nextAction: "审批",
        targetPath: "/付款管理/pay-1",
        tone: "warning"
      },
      {
        id: "settlement-archive:s-1",
        type: "archive",
        title: "结算归档确认",
        projectName: "测试项目",
        businessCode: "JS-1",
        businessType: "settlement",
        businessId: "s-1",
        amountText: "¥2,000.00",
        currentNode: "确认归档",
        stayedText: "2小时",
        nextAction: "确认归档",
        targetPath: "/结算管理/JS-1",
        tone: "warning"
      }
    ] as never);
    jest.spyOn(service as never, "myDraftWorkItems" as never).mockResolvedValue({ items: [], total: 0 } as never);
    jest.spyOn(service as never, "contractTakeoverWorkItems" as never).mockResolvedValue([] as never);
    jest.spyOn(service as never, "approvalWorkItems" as never).mockResolvedValue([] as never);
    jest.spyOn(service as never, "startedContractTakeoverWorkItems" as never).mockResolvedValue([] as never);
    jest.spyOn(service as never, "startedCompanyTransferWorkItems" as never).mockResolvedValue([] as never);
    jest.spyOn(service as never, "handledApprovalWorkItems" as never).mockResolvedValue([] as never);

    const workItems = await service.getWorkItems("reviewer");
    const mainItem = workItems.approvalCenter.pendingApproval.find(item => item.id === "approval:inst-1");
    const indItem = workItems.approvalCenter.pendingApproval.find(item => item.id === "settlement-archive:s-1");
    expect(approvalLogFindMany).toHaveBeenCalledTimes(1);
    expect(userFindMany).toHaveBeenCalledTimes(1);
    expect(mainItem?.latestInAppReminder).toEqual({
      id: "in-app-1",
      actorName: "王总",
      remindedAt: remindedAt.toISOString(),
      note: "请加急审批"
    });
    expect(indItem?.latestInAppReminder).toEqual({
      id: "ind-in-app-1",
      actorName: "李合同",
      remindedAt: remindedAt.toISOString(),
      note: "归档资料已齐"
    });
  });

  it("费用资金待办只展示可办项目的非零余额，办结或撤岗后消失", async () => {
    const approvedAt = new Date();
    const row = { id: "loan/1", code: "JK-01", claimType: "loan", loanFundingChannel: "company", status: "partially_disbursed", projectId: "project-1",
      approvedAt, updatedAt: approvedAt, requestedAmountCents: 1000n, companyPayableAmountCents: 0n, fundedAmountCents: 100n };
    const findMany = jest.fn().mockResolvedValue([
      row,
      { ...row, id: "expense-1", code: "BX-01", claimType: "reimbursement", status: "approved_pending_payment", companyPayableAmountCents: 300n },
      { ...row, id: "wrong-project", projectId: "project-2" },
      { ...row, id: "zero", fundedAmountCents: 1000n },
      { ...row, id: "final", status: "disbursed" }
    ]);
    const service = new MeService({ expenseClaim: { findMany } } as never, {} as never) as unknown as {
      expenseFundingWorkItems(scopes: Array<{ projectId: string; roleKeys: string[] }>, names: Map<string, string>): Promise<WorkItem[]>
    };
    const scopes = [{ projectId: "project-1", roleKeys: ["finance_staff"] }];
    const names = new Map([["project-1", "合成项目"]]);
    await expect(service.expenseFundingWorkItems(scopes, names)).resolves.toEqual([
      expect.objectContaining({ id: "expense-funding:loan_disbursement:loan/1", targetPath: "/费用与报销/loan%2F1",
        type: "payment_execution", currentNode: "登记公司放款", amountText: "¥9.00" }),
      expect.objectContaining({ id: "expense-funding:payment:expense-1", targetPath: "/费用与报销/expense-1",
        type: "payment_execution", currentNode: "登记实际付款", amountText: "¥2.00" })
    ]);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { voidedAt: null, OR: [
      { projectId: { in: ["project-1"] }, claimType: { in: ["reimbursement", "incidental_expense"] }, status: { in: ["approved_pending_payment", "partially_paid"] }, OR: [{ paymentSubject: null }, { paymentSubject: { not: "public_cash" } }] },
      { projectId: { in: ["project-1"] }, claimType: "loan", status: { in: ["approved_pending_disbursement", "partially_disbursed"] }, OR: [{ loanFundingChannel: "company" }, { loanFundingChannel: null }] }
    ] } }));
    await expect(service.expenseFundingWorkItems([{ projectId: "project-1", roleKeys: ["finance_director"] }], names)).resolves.toEqual([]);
    expect(findMany).toHaveBeenCalledTimes(1);
    findMany.mockResolvedValueOnce([{ ...row, status: "disbursed" }]);
    await expect(service.expenseFundingWorkItems(scopes, names)).resolves.toEqual([]);
  });

  it("reuses canonical pending work-item sources for the untruncated funds queue", async () => {
    const service = new MeService({$queryRaw:jest.fn().mockResolvedValue([])} as never, {} as never) as unknown as {
      getFundsPendingWorkItems(userId: string): Promise<WorkItem[]>;
      loadProjectRoleScopes(): Promise<Array<{ projectId: string; roleKeys: string[] }>>;
      projectNames(projectIds: string[]): Promise<Map<string, string>>;
      projectIdsFor(scopes: unknown[], actions: string[]): string[];
      paymentExecutionWorkItems(projectIds: string[], names: Map<string, string>, limit?: number): Promise<WorkItem[]>;
      spotPaymentExecutionWorkItems(projectIds: string[], names: Map<string, string>, limit?: number): Promise<WorkItem[]>;
      approvalWorkItems(scopes: unknown[], userId: string, mode: string, evaluatedAt: Date): Promise<WorkItem[]>;
    };
    const scopes = [{ projectId: "project-1", roleKeys: ["finance_staff"] }];
    const loadProjectRoleScopes = jest.spyOn(service, "loadProjectRoleScopes").mockResolvedValue(scopes);
    const projectNames = jest.spyOn(service, "projectNames").mockResolvedValue(new Map([["project-1", "科技园"]]));
    const projectIdsFor = jest.spyOn(service, "projectIdsFor").mockReturnValue(["project-1"]);
    const paymentExecutionWorkItems = jest.spyOn(service, "paymentExecutionWorkItems").mockResolvedValue([
      { businessType: "payment_request", businessId: "payment-1" }
    ] as WorkItem[]);
    const spotPaymentExecutionWorkItems = jest.spyOn(service, "spotPaymentExecutionWorkItems").mockResolvedValue([
      { businessType: "spot_payment", businessId: "spot-1" }
    ] as WorkItem[]);
    jest.spyOn(service, "approvalWorkItems").mockResolvedValue([
      { businessType: "spot_procurement_payment", businessId: "spot-approval-1" },
      { businessType: "contract", businessId: "contract-1" }
    ] as WorkItem[]);

    await expect(service.getFundsPendingWorkItems("finance-1")).resolves.toEqual([
      { businessType: "payment_request", businessId: "payment-1" },
      { businessType: "spot_payment", businessId: "spot-1" },
      { businessType: "spot_procurement_payment", businessId: "spot-approval-1" }
    ]);
    expect(loadProjectRoleScopes).toHaveBeenCalledWith("finance-1");
    expect(projectNames).toHaveBeenCalledWith(["project-1"]);
    expect(projectIdsFor).toHaveBeenCalled();
    expect(paymentExecutionWorkItems).toHaveBeenCalledWith(
      "finance-1",
      expect.any(Map),
      undefined
    );
    expect(spotPaymentExecutionWorkItems).toHaveBeenCalledWith(
      "finance-1",["project-1"],
      expect.any(Map),
      undefined
    );
  });

  it("reads funds pending ids only from the supplied transaction and shared budget", async () => {
    const tx = {
      userPosition: {
        findMany: jest.fn().mockImplementation(async ({ where }) =>
          where.projectId === null
            ? [{ positionId: "position-finance", projectId: null }]
            : [])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "position-finance", key: "finance_staff" }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockImplementation(async ({ where }) =>
          where.status?.in
            ? [{ id: "payment-1" }]
            : [])
      },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: { findMany: jest.fn() },
      user: { findMany: jest.fn() }
    };
    let used = 0;
    const budget = {
      remaining: () => 100 - used,
      consume: (rowCount: number) => {
        if (rowCount > 100 - used) throw new Error("budget exceeded");
        used += rowCount;
      }
    };
    const service = new MeService({} as never, {} as never);

    await expect(service.getFundsPendingBusinessIdsInTransaction(
      tx as never,
      "finance-1",
      ["project-1"],
      new Date("2026-09-12T00:00:00.000Z"),
      budget
    )).resolves.toEqual({
      contractPaymentIds: ["payment-1"],
      spotPaymentIds: [],
      expenseClaimIds: [],
      executionCapabilities: {
        isPublicCashCustodian: false,
        needsPublicCashCustodianSetup: false,
        hasGlobalFinanceStaff: true,
        financeStaffProjectIds: ["project-1"],
        executableContractPaymentProjectIds: ["project-1"]
      }
    });
    expect(tx.paymentRequest.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        projectId: { in: ["project-1"] },
        status: { in: ["approved_pending_payment", "partially_paid"] }
      }),
      take: expect.any(Number)
    }));
    expect(tx.approvalDelegation.findMany).not.toHaveBeenCalled();
    expect(used).toBeGreaterThan(0);
  });

  it("按拟付款主体将公共现金费用与零星材料实付待办精准分流给在任综合部主管，并识别未设保管人状态", async () => {
    const approvedAt = new Date("2026-12-09T02:00:00.000Z");
    const prismaMock = {
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-cd", projectId: null }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-cd", key: "comprehensive_director" }]) },
      registeredFundAccount: {
        findUnique: jest.fn().mockResolvedValue({ publicCashCustody: { currentCustodianId: "custodian-1" } })
      },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "bx-cash",
            code: "BX-20261208-004",
            claimType: "reimbursement",
            loanFundingChannel: null,
            paymentSubject: "public_cash",
            status: "approved_pending_payment",
            projectId: "project-1",
            approvedAt,
            updatedAt: approvedAt,
            requestedAmountCents: 548100n,
            companyPayableAmountCents: 548100n,
            fundedAmountCents: 0n
          },
          {
            id: "bx-company",
            code: "BX-20261208-005",
            claimType: "reimbursement",
            loanFundingChannel: null,
            paymentSubject: "company",
            status: "approved_pending_payment",
            projectId: "project-1",
            approvedAt,
            updatedAt: approvedAt,
            requestedAmountCents: 10000n,
            companyPayableAmountCents: 10000n,
            fundedAmountCents: 0n
          }
        ])
      }
    };
    const service = new MeService(prismaMock as never, {} as never) as unknown as {
      expenseFundingWorkItems(
        scopes: Array<{ projectId: string; roleKeys: string[] }>,
        names: Map<string, string>,
        userId?: string
      ): Promise<WorkItem[]>;
      getFundsPendingBusinessIdsInTransaction: MeService["getFundsPendingBusinessIdsInTransaction"];
    };
    const items = await service.expenseFundingWorkItems(
      [{ projectId: "project-1", roleKeys: ["comprehensive_director"] }],
      new Map([["project-1", "一标段"]]),
      "custodian-1"
    );
    expect(items).toEqual([
      expect.objectContaining({
        id: "expense-funding:payment_public_cash:bx-cash",
        businessCode: "BX-20261208-004",
        title: "待登记报销现金实付",
        currentNode: "登记公共现金实付",
        targetPath: "/费用与报销/bx-cash?openPayment=1",
        amountText: "¥5,481.00"
      })
    ]);

    const tx = {
      userPosition: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { projectId: unknown } }) =>
          where.projectId === null ? Promise.resolve([{ positionId: "pos-cd", projectId: null }]) : Promise.resolve([])
        )
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-cd", key: "comprehensive_director" }]) },
      registeredFundAccount: {
        findUnique: jest.fn().mockResolvedValue({ publicCashCustody: null })
      },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const budget = { remaining: () => 100, consume: jest.fn() };
    await expect(
      service.getFundsPendingBusinessIdsInTransaction(
        tx as never,
        "custodian-1",
        ["project-1"],
        approvedAt,
        budget
      )
    ).resolves.toMatchObject({
      contractPaymentIds: [],
      spotPaymentIds: [],
      expenseClaimIds: [],
      executionCapabilities: {
        isPublicCashCustodian: false,
        needsPublicCashCustodianSetup: true
      }
    });
  });

  it("derives the untruncated contract queue only from canonical contract pending sources", async () => {
    const service = new MeService({ contract: { findMany: jest.fn().mockResolvedValue([]) }, contractVersion: { findMany: jest.fn().mockResolvedValue([]) } } as never, {} as never) as unknown as {
      getContractPendingWorkItems(userId: string): Promise<WorkItem[]>;
      loadProjectRoleScopes(): Promise<Array<{ projectId: string; roleKeys: string[] }>>;
      projectNames(projectIds: string[]): Promise<Map<string, string>>;
      projectIdsFor(scopes: unknown[], actions: string[]): string[];
      contractArchiveWorkItems(...args: unknown[]): Promise<WorkItem[]>;
      contractSealFinalUploadWorkItems(...args: unknown[]): Promise<WorkItem[]>;
      contractFinalUploadSubstituteWorkItems(...args: unknown[]): Promise<WorkItem[]>;
      approvalWorkItems(scopes: unknown[], userId: string, mode: string, evaluatedAt: Date): Promise<WorkItem[]>;
    };
    const scopes = [{ projectId: "project-1", roleKeys: ["contract_staff"] }];
    jest.spyOn(service, "loadProjectRoleScopes").mockResolvedValue(scopes);
    jest.spyOn(service, "projectNames").mockResolvedValue(new Map([["project-1", "科技园"]]));
    jest.spyOn(service, "projectIdsFor").mockReturnValue(["project-1"]);
    const archive = jest.spyOn(service, "contractArchiveWorkItems").mockResolvedValue([
      { businessType: "contract_version", businessId: "archive-1" }
    ] as WorkItem[]);
    const handler = jest.spyOn(service, "contractSealFinalUploadWorkItems").mockResolvedValue([
      { businessType: "contract_version", businessId: "seal-1" }
    ] as WorkItem[]);
    jest.spyOn(service, "contractFinalUploadSubstituteWorkItems").mockResolvedValue([
      { businessType: "contract_version", businessId: "substitute-1" }
    ] as WorkItem[]);
    jest.spyOn(service, "approvalWorkItems").mockResolvedValue([
      { businessType: "contract_version", businessId: "approval-1" },
      { businessType: "settlement", businessId: "settlement-1" }
    ] as WorkItem[]);

    await expect(service.getContractPendingWorkItems("contract-1")).resolves.toEqual(expect.arrayContaining([
      { businessType: "contract_version", businessId: "archive-1" },
      { businessType: "contract_version", businessId: "seal-1" },
      { businessType: "contract_version", businessId: "substitute-1" },
      { businessType: "contract_version", businessId: "approval-1" }
    ]));
    expect(archive.mock.calls.map((args) => args[1])).toEqual([
      ["seal_approved_pending_archive"], ["pending_archive_confirm"]
    ]);
    expect(archive.mock.calls.every((args) => args[7] === undefined)).toBe(true);
    expect(handler).toHaveBeenCalledWith("contract-1", expect.any(Map), undefined);
  });

  it("does not read non-contract approvals or fund registrations for the contract queue", async () => {
    const findApprovals = jest.fn().mockResolvedValue([]);
    const findFundRegistrations = jest.fn().mockRejectedValue(new Error("fund registrations are outside the contract role"));
    const prisma = {
      approvalInstance: { findMany: findApprovals },
      fundAccountBalanceRegistration: { findMany: findFundRegistrations },
      $transaction: async (read: (tx: unknown) => Promise<unknown>) => read(prisma)
    };
    const service = new MeService(prisma as never, {} as never);
    const sources = service as unknown as {
      loadProjectRoleScopes(): Promise<unknown[]>;
      projectNames(): Promise<Map<string, string>>;
      contractV2LifecycleWorkItems(): Promise<{ pending: WorkItem[] }>;
      contractArchiveWorkItems(): Promise<WorkItem[]>;
      contractSealFinalUploadWorkItems(): Promise<WorkItem[]>;
      contractFinalUploadSubstituteWorkItems(): Promise<WorkItem[]>;
    };
    jest.spyOn(sources, "loadProjectRoleScopes").mockResolvedValue([]);
    jest.spyOn(sources, "projectNames").mockResolvedValue(new Map());
    jest.spyOn(sources, "contractV2LifecycleWorkItems").mockResolvedValue({ pending: [] });
    jest.spyOn(sources, "contractArchiveWorkItems").mockResolvedValue([]);
    jest.spyOn(sources, "contractSealFinalUploadWorkItems").mockResolvedValue([]);
    jest.spyOn(sources, "contractFinalUploadSubstituteWorkItems").mockResolvedValue([]);

    await expect(service.getContractPendingWorkItems("handler")).resolves.toEqual([]);
    expect(findApprovals).toHaveBeenCalledWith(expect.objectContaining({
      // 合同履约确认与新签表外/对上合同申请属于合同域待办，仍不得读取结算、付款或资金登记来源。
      where: expect.objectContaining({
        businessType: {
          in: ["contract_version", "contract_work_completion", "external_contract_application"]
        }
      })
    }));
    expect(findFundRegistrations).not.toHaveBeenCalled();
  });

  it("derives the untruncated settlement queue only from canonical settlement pending sources", async () => {
    const service = new MeService({} as never, {} as never) as unknown as {
      getSettlementPendingWorkItems(userId: string): Promise<WorkItem[]>;
      loadProjectRoleScopes(): Promise<Array<{ projectId: string; roleKeys: string[] }>>;
      projectNames(projectIds: string[]): Promise<Map<string, string>>;
      projectIdsFor(scopes: unknown[], actions: string[]): string[];
      settlementArchiveWorkItems(...args: unknown[]): Promise<WorkItem[]>;
      failedSettlementGenerationWorkItems(...args: unknown[]): Promise<WorkItem[]>;
      approvalWorkItems(scopes: unknown[], userId: string, mode: string, evaluatedAt: Date): Promise<WorkItem[]>;
    };
    const scopes = [{ projectId: "project-1", roleKeys: ["contract_staff"] }];
    jest.spyOn(service, "loadProjectRoleScopes").mockResolvedValue(scopes);
    jest.spyOn(service, "projectNames").mockResolvedValue(new Map([["project-1", "科技园"]]));
    jest.spyOn(service, "projectIdsFor").mockReturnValue(["project-1"]);
    const archive = jest.spyOn(service, "settlementArchiveWorkItems").mockResolvedValue([
      { businessType: "settlement", businessId: "archive-1" }
    ] as WorkItem[]);
    const failed = jest.spyOn(service, "failedSettlementGenerationWorkItems").mockResolvedValue([
      { businessType: "settlement", businessId: "failed-1" }
    ] as WorkItem[]);
    jest.spyOn(service, "approvalWorkItems").mockResolvedValue([
      { businessType: "settlement", businessId: "approval-1" },
      { businessType: "contract_version", businessId: "contract-1" }
    ] as WorkItem[]);

    await expect(service.getSettlementPendingWorkItems("settlement-1")).resolves.toEqual(expect.arrayContaining([
      { businessType: "settlement", businessId: "archive-1" },
      { businessType: "settlement", businessId: "failed-1" },
      { businessType: "settlement", businessId: "approval-1" }
    ]));
    expect(archive).toHaveBeenCalledTimes(3);
    expect(archive.mock.calls.every((args) => args[7] === true)).toBe(true);
    expect(failed).toHaveBeenCalledWith(["project-1"], expect.any(Map), true);
  });

  it("公司日常报销为兼岗本人保留每组待办，停用岗位及非当前轮不再出现", async () => {
    const updatedAt = new Date("2026-11-24T03:00:00Z");
    const instance = {
      id: "expense-round", businessType: "expense_claim", businessId: "claim-1", flowType: "expense_claim.approve",
      status: "in_progress", currentNodeIndex: 0, applicantUserId: "applicant-1", createdAt: updatedAt, updatedAt,
      frozenNodes: [
        { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"], protocolVersion: 1, executionMode: "parallel",
          approvedRoleKeys: [] as string[], roleScopesByRole: { comprehensive_director: "global" }, candidateUserIdsByRole: { comprehensive_director: ["actor-1"] } },
        { name: "财务主管", mode: "any", roleKeys: ["finance_director"], protocolVersion: 1, executionMode: "parallel",
          candidatePolicy: "current_role_scope", roleScopesByRole: { finance_director: "global" }, candidateUserIdsByRole: { finance_director: [] } },
        { name: "负责人", mode: "any", roleKeys: ["general_manager"], protocolVersion: 1, executionMode: "parallel",
          roleScopesByRole: { general_manager: "global" }, candidateUserIdsByRole: { general_manager: ["other-1"] } }
      ]
    };
    const claim = {
      id: "claim-1", projectId: null, code: "BX-001", reason: "差旅费",
      claimType: "reimbursement", generalProcurementId: null, actualPurchaseBatchId: null, status: "approval_pending",
      approvalInstanceId: instance.id, requestedAmountCents: 100n
    };
    const globalRoles = [{ positionId: "position-1" }, { positionId: "position-2" }];
    const prisma = {
      $transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> => run(prisma),
      $queryRaw: jest.fn().mockResolvedValue([]),
      userPosition: { findMany: jest.fn(({ where }) => where.projectId === null ? globalRoles : []) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn(async ({ where }) => where.id.in.map((id: string) => ({
        id, key: id === "position-1" ? "comprehensive_director" : "finance_director"
      }))) },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn() },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn() },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn(({ where }) => where.applicantUserId ? [] : [instance]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([claim]) },
      user: { findUnique: jest.fn().mockResolvedValue({ id: "actor-1", isActive: true }), findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new MeService(prisma as never, {} as never);
    const pending = async () => (await service.getWorkItems("actor-1")).approvalCenter.pendingApproval;

    await expect(pending()).resolves.toEqual([expect.objectContaining({
      id: "approval:expense-round", projectName: "公司日常", currentNode: "综合部主管、财务主管",
      businessType: "expense_claim", targetPath: "/费用与报销/claim-1", canHandle: true, actionGroup: "approval",
      parallelCompletion: { completed: 0, total: 3 }
    })]);
    await expect(service.getWorkbenchSummary("actor-1")).resolves.toMatchObject({
      cards: expect.arrayContaining([expect.objectContaining({ id: "approval_todo", count: 1, targetPath: "/审批中心" })])
    });
    instance.frozenNodes[0].approvedRoleKeys = ["comprehensive_director"];
    await expect(pending()).resolves.toEqual([expect.objectContaining({ currentNode: "财务主管", parallelCompletion: { completed: 1, total: 3 } })]);
    instance.frozenNodes[0].approvedRoleKeys = [];
    globalRoles.pop();
    await expect(pending()).resolves.toEqual([expect.objectContaining({ currentNode: "综合部主管" })]);
    claim.approvalInstanceId = "different-round";
    await expect(pending()).resolves.toEqual([]);
  });

  it("审批中心委托并入待审批、逾期作为筛选，摘要显示发起人、状态和并联完成数", async () => {
    const updatedAt = new Date(Date.now() - 72 * 3_600_000);
    const instance = {
      id: "approval-1",
      businessType: "settlement",
      businessId: "settlement-1",
      status: "in_progress",
      currentNodeIndex: 0,
      frozenNodes: [
        { name: "合同部主管", mode: "any", roleKeys: ["contract_director"], protocolVersion: 1,
          executionMode: "parallel", approvedRoleKeys: ["contract_director"] },
        { name: "项目经理", mode: "any", roleKeys: ["project_manager"], protocolVersion: 1,
          executionMode: "parallel", approvedRoleKeys: [] }
      ],
      applicantUserId: "applicant-1",
      createdAt: updatedAt,
      updatedAt
    };
    const prisma = {
      $transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> => run(prisma),
      $queryRaw: jest.fn().mockResolvedValue([]),
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([
          { projectId: "project-1", positionKey: "project_manager" }
        ])
      },
      project: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: { isActive?: boolean } }) => {
          if (where?.isActive) return [{ id: "project-1" }];
          return [{ id: "project-1", name: "测试项目" }];
        })
      },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn() },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn() },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { applicantUserId?: string } }) => {
          if (where.applicantUserId) return [];
          return [instance];
        })
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "settlement-1", projectId: "project-1", contractId: "contract-1", code: "JS-001",
            periodLabel: "2026-07", amountCents: 100000n }
        ])
      },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "contract-1", projectId: "project-1", code: "HT-001", temporaryCode: null,
            name: "测试合同", counterparty: "测试供应商" }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "applicant-1", name: "申请人甲" }])
      }
    };
    const service = new MeService(prisma as never, {} as never);

    const result = await service.getWorkItems("user-1");

    expect(Object.keys(result.approvalCenter).sort()).toEqual(["handledByMe", "pendingApproval", "startedByMe", "upcomingApproval"]);
    expect(result.approvalCenter).not.toHaveProperty("delegatedToMe");
    expect(result.approvalCenter).not.toHaveProperty("overdueReminder");
    expect(result.approvalCenter.pendingApproval[0]).toMatchObject({
      id: "approval:approval-1",
      overdue: true,
      canHandle: true,
      applicantName: "申请人甲",
      businessStatus: "in_progress",
      parallelCompletion: { completed: 1, total: 2 }
    });
  });
});

describe("MeService takeover handover continuation", () => {
  function fixture(settlementCount: number, paymentCount: number) {
    const handover = {
      schemaVersion: 1,
      revision: 1,
      assignments: {
        contract: "contract-1",
        finance: "finance-1",
        supervisor: "supervisor-1"
      }
    };
    const prisma = {
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "takeover-1",
            projectId: "project-1",
            contractId: "contract-row-1",
            contractVersionId: "version-1",
            confirmedAt: new Date("2026-11-01T00:00:00Z")
          }
        ])
      },
      contractTakeoverConfirmationEvent: {
        findMany: jest.fn().mockResolvedValue([
          { takeoverId: "takeover-1", responseSnapshot: handover }
        ])
      },
      settlement: {
        groupBy: jest.fn().mockResolvedValue(
          settlementCount
            ? [{ contractVersionId: "version-1", _count: { _all: settlementCount } }]
            : []
        )
      },
      paymentRequest: {
        groupBy: jest.fn().mockResolvedValue(
          paymentCount
            ? [{ contractVersionId: "version-1", _count: { _all: paymentCount } }]
            : []
        )
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "contract-row-1", code: "HT-416", temporaryCode: null, name: "历史合同" }
        ])
      }
    };
    const service = new MeService(prisma as never, {} as never) as unknown as {
      contractTakeoverHandoverWorkItems(
        userId: string,
        scopes: Array<{ projectId: string }>,
        projectNameById: Map<string, string>
      ): Promise<WorkItem[]>;
    };
    return { service, prisma };
  }

  it("gives the registered contract handler the new-settlement todo only after takeover", async () => {
    const { service } = fixture(0, 0);
    const items = await service.contractTakeoverHandoverWorkItems(
      "contract-1",
      [{ projectId: "project-1" }],
      new Map([["project-1", "一号项目"]])
    );
    expect(items).toEqual([
      expect.objectContaining({
        id: "takeover-continuation:takeover-1:contract",
        projectId: "project-1",
        businessType: "contract_takeover",
        businessId: "takeover-1",
        currentNode: "继续办理新结算",
        targetPath: "/结算工作台/已签登记?projectId=project-1&contractId=contract-row-1"
      })
    ]);
    await expect(
      service.contractTakeoverHandoverWorkItems(
        "finance-1",
        [{ projectId: "project-1" }],
        new Map()
      )
    ).resolves.toEqual([]);
    await expect(
      service.contractTakeoverHandoverWorkItems(
        "outsider",
        [{ projectId: "project-1" }],
        new Map()
      )
    ).resolves.toEqual([]);
  });

  it("moves the follow-up todo to the registered finance handler after a settlement exists", async () => {
    const { service } = fixture(1, 0);
    await expect(
      service.contractTakeoverHandoverWorkItems(
        "contract-1",
        [{ projectId: "project-1" }],
        new Map()
      )
    ).resolves.toEqual([]);
    const items = await service.contractTakeoverHandoverWorkItems(
      "finance-1",
      [{ projectId: "project-1" }],
      new Map()
    );
    expect(items).toEqual([
      expect.objectContaining({
        id: "takeover-continuation:takeover-1:finance",
        currentNode: "登记后续付款"
      })
    ]);
  });

  it("closes the finance todo once a payment exists", async () => {
    const { service } = fixture(1, 1);
    await expect(
      service.contractTakeoverHandoverWorkItems(
        "finance-1",
        [{ projectId: "project-1" }],
        new Map()
      )
    ).resolves.toEqual([]);
  });

  it("includes signing identity for takeover classification, routes drafts with takeoverId, tracks started takeovers, and scopes simple needs_supplement (P1-3, P1-4, P2-6)", async () => {
    const updatedAt = new Date("2026-11-10T08:00:00.000Z");
    const simpleTakeoverDraft = {
      id: "tk-draft-1",
      projectId: "project-1",
      contractId: "contract-1",
      contractVersionId: "version-1",
      createdByUserId: "creator-1",
      takeoverStatus: "draft",
      historicalApprovalPendingPaymentCents: 0n,
      historicalApprovedPendingPaymentCents: 0n,
      historicalPaidCents: 100_000n,
      historicalProxyPaidCents: 0n,
      historicalAdvancePaidCents: 0n,
      historicalRetentionWithheldCents: 0n,
      otherConfirmedOccupancyCents: 0n,
      historicalBalanceConfirmedAt: null,
      updatedAt
    };
    const simpleTakeoverReturned = {
      ...simpleTakeoverDraft,
      id: "tk-returned-1",
      contractId: "contract-2",
      contractVersionId: "version-2",
      createdByUserId: "other-creator",
      takeoverStatus: "needs_supplement"
    };
    const simpleTakeoverPendingFinance = {
      ...simpleTakeoverDraft,
      id: "tk-started-1",
      contractId: "contract-3",
      contractVersionId: "version-3",
      createdByUserId: "creator-1",
      takeoverStatus: "pending_finance"
    };
    const versions = [
      {
        id: "version-1",
        amountCents: 500_000n,
        signingSubjectType: "our_company",
        companyEntityIdSnapshot: "co-1",
        companyEntityVersionId: "co-v1",
        affiliateAssignmentId: null,
        affiliateBusinessPartyVersionId: null,
        draftData: { simpleTakeover: { entry: "simple_takeover" } }
      },
      {
        id: "version-2",
        amountCents: 500_000n,
        signingSubjectType: "affiliate",
        companyEntityIdSnapshot: null,
        companyEntityVersionId: null,
        affiliateAssignmentId: "aff-1",
        affiliateBusinessPartyVersionId: "bp-v1",
        draftData: { simpleTakeover: { entry: "simple_takeover" } }
      },
      {
        id: "version-3",
        amountCents: 600_000n,
        signingSubjectType: "our_company",
        companyEntityIdSnapshot: "co-1",
        companyEntityVersionId: "co-v1",
        affiliateAssignmentId: null,
        affiliateBusinessPartyVersionId: null,
        draftData: { simpleTakeover: { entry: "simple_takeover" } }
      }
    ];
    const prisma = {
      $transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> => run(prisma),
      $queryRaw: jest.fn().mockResolvedValue([]),
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([
          { projectId: "project-1", positionKey: "contract_staff" },
          { projectId: "project-1", positionKey: "finance_director" }
        ])
      },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", name: "一号项目" }]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: {
        findMany: jest.fn().mockImplementation(({ where }: {
          where: { takeoverStatus?: { in?: string[] } | string; createdByUserId?: string };
        }) => {
          const statuses = Array.isArray((where.takeoverStatus as { in?: string[] })?.in)
            ? (where.takeoverStatus as { in: string[] }).in
            : typeof where.takeoverStatus === "string"
              ? [where.takeoverStatus]
              : [];
          if (where.createdByUserId === "creator-1" && statuses.includes("pending_finance")) {
            return [simpleTakeoverPendingFinance];
          }
          if (statuses.includes("draft")) return [simpleTakeoverDraft];
          if (statuses.includes("needs_supplement")) return [simpleTakeoverReturned];
          if (statuses.includes("pending_finance")) return [simpleTakeoverPendingFinance];
          return [];
        }),
        count: jest.fn().mockResolvedValue(1)
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "contract-1", code: "HT-1", temporaryCode: null, name: "历史表内草稿", counterparty: "乙方1" },
          { id: "contract-2", code: "HT-2", temporaryCode: null, name: "历史挂靠退回", counterparty: "乙方2" },
          { id: "contract-3", code: "HT-3", temporaryCode: null, name: "历史待财务核对", counterparty: "乙方3" }
        ])
      },
      contractVersion: { findMany: jest.fn().mockResolvedValue(versions) },
      archiveRecord: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      contractSealTask: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      spotProcurement: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeoverConfirmationEvent: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new MeService(prisma as never, {} as never);

    const result = await service.getWorkItems("creator-1");

    // P1-4: home draft link includes ?takeoverId=...
    expect(result.queues.drafts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "takeover:tk-draft-1",
          targetPath: "/历史合同接管?takeoverId=tk-draft-1"
        })
      ])
    );
    // P1-4: started queue includes user's own pending_finance takeover
    expect(result.queues.started).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "takeover-started:tk-started-1",
          currentNode: "待财务主管复核",
          targetPath: "/历史合同接管?takeoverId=tk-started-1",
          contractRelationshipLabel: "表内（我方签约）"
        })
      ])
    );
    // P1-3: pending takeover item has businessType/businessId/projectId and classified label
    expect(result.queues.pending).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "takeover:tk-started-1",
          projectId: "project-1",
          businessType: "contract_takeover",
          businessId: "tk-started-1",
          contractRelationshipLabel: "表内（我方签约）"
        })
      ])
    );
    // P2-6: simple takeover needs_supplement owned by other-creator is NOT shown to creator-1,
    // and phantom finance payment-evidence todo is NOT emitted for simple takeover.
    expect(result.queues.pending.some((item) => item.id === "takeover:tk-returned-1")).toBe(false);
    expect(result.queues.pending.some((item) => item.id === "takeover-payment-evidence:tk-returned-1")).toBe(false);
  });

  it("并联表外/对上合同申请在待审、兼岗待审与我发起的队列中均正确展示并统计数量", async () => {
    const updatedAt = new Date("2026-12-14T01:00:00Z");
    const instance = {
      id: "ext-parallel-round-1",
      businessType: "external_contract_application",
      businessId: "ext-app-1",
      flowType: "external_contract_outside",
      status: "in_progress",
      currentNodeIndex: 0,
      applicantUserId: "staff-1",
      createdAt: updatedAt,
      updatedAt,
      frozenNodes: [
        {
          name: "合同部主管",
          mode: "any",
          roleKeys: ["contract_director"],
          protocolVersion: 1,
          executionMode: "parallel",
          approvedRoleKeys: [] as string[],
          candidateUserIds: ["director-1"],
          candidateUserIdsByRole: { contract_director: ["director-1"] },
          roleScopesByRole: { contract_director: "global" }
        },
        {
          name: "副总经理",
          mode: "any",
          roleKeys: ["deputy_general_manager"],
          protocolVersion: 1,
          executionMode: "parallel",
          approvedRoleKeys: [] as string[],
          candidateUserIds: ["dual-1"],
          candidateUserIdsByRole: { deputy_general_manager: ["dual-1"] },
          roleScopesByRole: { deputy_general_manager: "global" }
        },
        {
          name: "董事长/总经理",
          mode: "any",
          roleKeys: ["chairman", "general_manager"],
          protocolVersion: 1,
          executionMode: "parallel",
          approvedRoleKeys: [] as string[],
          candidateUserIds: ["dual-1"],
          candidateUserIdsByRole: { chairman: ["dual-1"] },
          roleScopesByRole: { chairman: "global", general_manager: "global" }
        }
      ]
    };

    const userPositionsByUser: Record<string, Array<{ positionId: string; projectId: string | null }>> = {
      "dual-1": [
        { positionId: "pos-dgm", projectId: null },
        { positionId: "pos-chairman", projectId: null }
      ],
      "staff-1": [{ positionId: "pos-staff", projectId: "project-1" }]
    };

    const prisma = {
      $transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> => run(prisma),
      $queryRaw: jest.fn().mockResolvedValue([]),
      userPosition: {
        findMany: jest.fn(({ where }: { where: { userId?: string; projectId?: unknown } }) => {
          const all = userPositionsByUser[where.userId ?? ""] ?? [];
          if (where.projectId === null) return all.filter((r) => r.projectId === null);
          return all;
        })
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      project: {
        findMany: jest.fn(({ where }: { where?: { isActive?: boolean } }) =>
          where?.isActive ? [{ id: "project-1" }] : [{ id: "project-1", name: "测试项目A" }]
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pos-dgm", key: "deputy_general_manager" },
          { id: "pos-chairman", key: "chairman" },
          { id: "pos-staff", key: "contract_staff" }
        ])
      },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      archiveRecord: { findMany: jest.fn().mockResolvedValue([]) },
      contractSealTask: { findMany: jest.fn().mockResolvedValue([]) },
      contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurement: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      contractTakeoverConfirmationEvent: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findMany: jest.fn(({ where }: { where?: { applicantUserId?: string } }) => {
          if (where?.applicantUserId) {
            return where.applicantUserId === "staff-1" ? [instance] : [];
          }
          return [instance];
        })
      },
      externalContractApplication: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ext-app-1",
            projectId: "project-1",
            applicationCode: "BW-2026-010",
            applicationType: "outside",
            contractName: "钢筋采购表外合同",
            counterpartyName: "华东钢材有限公司",
            amountCents: 5000000n
          }
        ])
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "dual-1", isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "staff-1", name: "合同专员张" }])
      }
    };

    const service = new MeService(prisma as never, {} as never);

    // 1. Multi-duty executive sees pending approval with joined duty names and parallelCompletion
    const dualItems = await service.getWorkItems("dual-1");
    expect(dualItems.approvalCenter.pendingApproval).toEqual([
      expect.objectContaining({
        id: "approval:ext-parallel-round-1",
        businessType: "external_contract_application",
        businessId: "ext-app-1",
        currentNode: "副总经理、董事长/总经理",
        parallelCompletion: { completed: 0, total: 3 }
      })
    ]);

    const dualSummary = await service.getWorkbenchSummary("dual-1");
    expect(dualSummary.cards).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "approval_todo", count: 1 })])
    );

    // 2. After dual-1 completes DGM duty, only chairman duty remains in pending
    instance.frozenNodes[1].approvedRoleKeys = ["deputy_general_manager"];
    const dualAfterOne = await service.getWorkItems("dual-1");
    expect(dualAfterOne.approvalCenter.pendingApproval).toEqual([
      expect.objectContaining({
        currentNode: "董事长/总经理",
        parallelCompletion: { completed: 1, total: 3 }
      })
    ]);

    // 3. After dual-1 completes chairman duty too, item disappears from dual-1 pending
    instance.frozenNodes[2].approvedRoleKeys = ["chairman"];
    const dualAfterBoth = await service.getWorkItems("dual-1");
    expect(dualAfterBoth.approvalCenter.pendingApproval).toEqual([]);

    // 4. Applicant (contract_staff without any approver role) still sees it in startedByMe
    const staffItems = await service.getWorkItems("staff-1");
    expect(staffItems.approvalCenter.startedByMe).toEqual([
      expect.objectContaining({
        id: "approval:ext-parallel-round-1",
        businessType: "external_contract_application",
        currentNode: "多人审批",
        parallelCompletion: { completed: 2, total: 3 }
      })
    ]);
  });

  it("never pushes company payment execution bell work-items to finance_director or comprehensive_director for expense claims or temporary contract advances", async () => {
    const expenseFindMany = jest.fn().mockResolvedValue([
      {
        id: "claim-company-1",
        projectId: "proj-1",
        code: "BX-20261214-001",
        claimType: "reimbursement",
        loanFundingChannel: null,
        paymentSubject: "company",
        status: "approved_pending_payment",
        requestedAmountCents: 10000n,
        companyPayableAmountCents: 10000n,
        fundedAmountCents: 0n,
        approvedAt: new Date("2026-12-14T00:00:00Z"),
        updatedAt: new Date("2026-12-14T00:00:00Z")
      },
      {
        id: "loan-company-1",
        projectId: "proj-1",
        code: "JK-20261214-001",
        claimType: "loan",
        loanFundingChannel: "company",
        paymentSubject: null,
        status: "approved_pending_disbursement",
        requestedAmountCents: 20000n,
        companyPayableAmountCents: 0n,
        fundedAmountCents: 0n,
        approvedAt: new Date("2026-12-14T00:00:00Z"),
        updatedAt: new Date("2026-12-14T00:00:00Z")
      }
    ]);
    const advanceFindMany = jest.fn().mockResolvedValue([
      {
        id: "adv-1",
        code: "ZF-20261214-001",
        projectId: "proj-1",
        payeeNameSnapshot: "甲供应商",
        approvedAmountCents: 50000n,
        requestedAmountCents: 50000n,
        paidAmountCents: 0n,
        updatedAt: new Date("2026-12-14T00:00:00Z")
      }
    ]);
    const prisma = {
      expenseClaim: { findMany: expenseFindMany },
      temporaryContractAdvance: { findMany: advanceFindMany },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new MeService(prisma as never, {} as never) as unknown as {
      expenseFundingWorkItems(
        scopes: Array<{ projectId: string; roleKeys: string[] }>,
        names: ReadonlyMap<string, string>,
        userId?: string
      ): Promise<WorkItem[]>;
      temporaryContractAdvanceExecutionWorkItems(
        scopes: Array<{ projectId: string; roleKeys: string[] }>,
        names: ReadonlyMap<string, string>
      ): Promise<WorkItem[]>;
    };
    const names = new Map([["proj-1", "测试项目"]]);

    // finance_director -> ZERO bell items on both expense funding and temporary contract advance
    await expect(
      service.expenseFundingWorkItems([{ projectId: "proj-1", roleKeys: ["finance_director"] }], names, "fd-1")
    ).resolves.toEqual([]);
    await expect(
      service.temporaryContractAdvanceExecutionWorkItems([{ projectId: "proj-1", roleKeys: ["finance_director"] }], names)
    ).resolves.toEqual([]);

    // comprehensive_director -> ZERO bell items on company expense funding and temporary contract advance
    await expect(
      service.expenseFundingWorkItems([{ projectId: "proj-1", roleKeys: ["comprehensive_director"] }], names, "cd-1")
    ).resolves.toEqual([]);
    await expect(
      service.temporaryContractAdvanceExecutionWorkItems([{ projectId: "proj-1", roleKeys: ["comprehensive_director"] }], names)
    ).resolves.toEqual([]);

    // finance_staff -> receives both expense funding and temporary contract advance bell items
    const cashierExpenseItems = await service.expenseFundingWorkItems(
      [{ projectId: "proj-1", roleKeys: ["finance_staff"] }],
      names,
      "cashier-1"
    );
    expect(cashierExpenseItems).toHaveLength(2);
    const cashierAdvanceItems = await service.temporaryContractAdvanceExecutionWorkItems(
      [{ projectId: "proj-1", roleKeys: ["finance_staff"] }],
      names
    );
    expect(cashierAdvanceItems).toHaveLength(1);
    expect(cashierAdvanceItems[0]).toMatchObject({
      businessType: "temporary_contract_advance",
      businessId: "adv-1"
    });
  });

  it("exposes company-level incidental_expense (line 4076 fix), 4 newly wired ApprovalInstance types, company_transfer startedByMe, and V1 contract_seal", async () => {
    const now = new Date("2026-12-14T08:00:00Z");
    const prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "u-exec", isActive: true }),
        findMany: jest.fn().mockResolvedValue([
          { id: "u-staff", name: "经办人小李" },
          { id: "u-exec", name: "财务与高管" }
        ])
      },
      userPosition: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { projectId?: unknown } }) =>
          where.projectId === null || where.projectId === undefined
            ? [
                { positionId: "pos-fd", projectId: null },
                { positionId: "pos-chair", projectId: null },
                { positionId: "pos-cd", projectId: null }
              ]
            : []
        )
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pos-fd", key: "finance_director" },
          { id: "pos-chair", key: "chairman" },
          { id: "pos-cd", key: "comprehensive_director" }
        ])
      },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", name: "一号工程", isActive: true }]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-v1", projectId: "p-1", code: "HT-V1", temporaryCode: null, name: "V1用章合同", ownerUserId: "u-staff" }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: { status?: unknown } }) => {
          if (where?.status === "approved_pending_seal") {
            return [
              {
                id: "cv-v1",
                contractId: "c-v1",
                status: "approved_pending_seal",
                amountCents: 100000n,
                numericProtocolVersion: 1,
                signingSubjectType: "inside",
                contractGovernanceVersion: 1,
                updatedAt: now
              }
            ];
          }
          return [];
        })
      },
      contractSealTask: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: { status?: unknown } }) => {
          if (where?.status && typeof where.status === "object" && "not" in where.status) {
            return [{ id: "st-1", contractVersionId: "cv-v1", status: "pending_approval", handlerUserId: "u-staff" }];
          }
          return [];
        })
      },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementVersion: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      generalProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue(null) },
      companyTransfer: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: { applicantUserId?: string } }) =>
          where?.applicantUserId === "u-exec"
            ? [
                {
                  id: "ct-started-1",
                  code: "HZ-999",
                  reason: "公司内部调拨",
                  status: "submitted",
                  amountCents: 200000n,
                  sourceProjectId: null,
                  destinationProjectId: null,
                  requiresParallelRepaymentApproval: false,
                  createdAt: now,
                  updatedAt: now
                }
              ]
            : []
        )
      },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ec-company-direct",
            projectId: null,
            code: "FY-DIRECT-1",
            reason: "公司日常无合同直接付款",
            requestedAmountCents: 35000n,
            claimType: "incidental_expense",
            generalProcurementId: null,
            linkedProcurementKind: null,
            actualPurchaseBatchId: null,
            approvalInstanceId: "ap-ec-direct",
            status: "approval_pending"
          }
        ])
      },
      projectSettlementExceptionQuota: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pseq-1", projectId: "p-1", amountCents: 250000n, reason: "超结算例外付款" }
        ])
      },
      approvalInstance: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: { applicantUserId?: string } }) => {
          if (where?.applicantUserId) return [];
          return [
            {
              id: "ap-ec-direct",
              businessType: "expense_claim",
              businessId: "ec-company-direct",
              flowType: "expense_claim.approve",
              status: "in_progress",
              currentNodeIndex: 0,
              applicantUserId: "u-staff",
              createdAt: now,
              updatedAt: now,
              frozenNodes: [
                {
                  protocolVersion: 1,
                  executionMode: "parallel",
                  name: "财务主管审批",
                  mode: "any",
                  roleKeys: ["finance_director"],
                  roleScopesByRole: { finance_director: "global" },
                  candidatePolicy: "current_role_scope",
                  approvedRoleKeys: []
                }
              ]
            }
          ];
        })
      },
      $queryRaw: jest.fn().mockResolvedValue([])
    } as Record<string, unknown>;
    prisma.$transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma);

    const service = new MeService(prisma as never, {} as never);
    const workItems = await service.getWorkItems("u-exec");

    const pendingIds = workItems.queues.pending.map((i) => i.id);
    const approvalIds = workItems.approvalCenter.pendingApproval.map((i) => i.id);
    for (const expectedId of [
      "approval:ap-ec-direct",
      "contract-archive:cv-v1"
    ]) {
      expect(pendingIds).toContain(expectedId);
      expect(approvalIds).toContain(expectedId);
    }

    const v1Seal = workItems.queues.pending.find((i) => i.id === "contract-archive:cv-v1");
    expect(v1Seal).toMatchObject({
      actionGroup: "approval",
      canHandle: true,
      applicantName: "经办人小李",
      currentNode: "待同意用章"
    });

    expect(workItems.approvalCenter.startedByMe).toContainEqual(
      expect.objectContaining({
        id: "company-transfer-started:ct-started-1",
        businessType: "company_transfer",
        canHandle: false
      })
    );

    const summary = await service.getWorkbenchSummary("u-exec");
    const approvalCard = summary.cards.find((c) => c.id === "approval_todo");
    expect(approvalCard?.count).toBe(1);
  });

  it("returns untruncated >30 pending/approval items with accurate approvalCenterMeta and navBadgeCounts, and includes review items while excluding payment_execution from pendingApproval", async () => {
    const baseTime = new Date("2026-12-14T08:00:00Z").getTime();
    const instances = Array.from({ length: 35 }, (_, i) => ({
      id: `ap-bulk-${i + 1}`,
      businessType: "payment_request",
      businessId: `pay-${i + 1}`,
      flowType: "payment.approve",
      status: "in_progress",
      currentNodeIndex: 0,
      applicantUserId: "u-staff",
      createdAt: new Date(baseTime + i * 1000),
      updatedAt: new Date(baseTime + i * 1000),
      frozenNodes: [{ name: "项目经理审批", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [] }]
    }));
    const payments = Array.from({ length: 35 }, (_, i) => ({
      id: `pay-${i + 1}`,
      projectId: "p-1",
      contractId: "c-1",
      code: `FK-${i + 1}`,
      requestedAmountCents: 10000n,
      updatedAt: new Date(baseTime + i * 1000)
    }));

    const prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "u-pm", isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "u-staff", name: "制单人" }])
      },
      userPosition: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { projectId?: unknown } }) =>
          where.projectId === null
            ? [{ positionId: "pos-cd", projectId: null }, { positionId: "pos-fs", projectId: null }]
            : [{ positionId: "pos-pm", projectId: "p-1" }]
        )
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pos-pm", key: "project_manager" },
          { id: "pos-cd", key: "contract_director" },
          { id: "pos-fs", key: "finance_staff" }
        ])
      },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", name: "大项目", isActive: true }]) },
      contract: { findMany: jest.fn().mockResolvedValue([{ id: "c-1", projectId: "p-1", code: "HT-1", temporaryCode: null, name: "合同1", ownerUserId: "u-staff" }]) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: { takeoverStatus?: { in?: string[] }; createdByUserId?: string } }) =>
          where?.takeoverStatus?.in?.includes("pending_review") && !where?.createdByUserId
            ? [{ id: "tk-rev-1", projectId: "p-1", contractId: "c-1", contractVersionId: "cv-1", createdByUserId: "u-staff", historicalBalanceConfirmedAt: null, updatedAt: new Date(baseTime) }]
            : []
        ),
        count: jest.fn().mockResolvedValue(0)
      },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: { id?: { in?: string[] } } }) =>
          where?.id?.in ? payments : []
        )
      },
      projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementVersion: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      generalProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: { voidedAt?: unknown } }) =>
          where?.voidedAt === null
            ? [
                {
                  id: "ec-pay-1",
                  projectId: "p-1",
                  code: "BX-PAY-1",
                  claimType: "reimbursement",
                  loanFundingChannel: null,
                  paymentSubject: "company",
                  status: "approved_pending_payment",
                  requestedAmountCents: 10000n,
                  companyPayableAmountCents: 10000n,
                  fundedAmountCents: 0n,
                  approvedAt: new Date(baseTime),
                  updatedAt: new Date(baseTime)
                }
              ]
            : []
        )
      },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: { applicantUserId?: string } }) =>
          where?.applicantUserId ? [] : instances
        )
      },
      $queryRaw: jest.fn().mockResolvedValue([])
    } as Record<string, unknown>;
    prisma.$transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma);

    const service = new MeService(prisma as never, {} as never);
    const result = await service.getWorkItems("u-pm");

    // 35 approvals + 1 takeover review + 1 payment_execution = 37 pending (UNTRUNCATED!)
    expect(result.queues.pending).toHaveLength(37);
    expect(result.queueMeta.pending).toEqual({ total: 37, returned: 37, truncated: false });

    // pendingApproval = 35 approval + 1 review = 36 (excludes payment_execution!)
    expect(result.approvalCenter.pendingApproval).toHaveLength(36);
    expect(result.approvalCenter.pendingApproval.some((i) => i.id === "takeover:tk-rev-1")).toBe(true);
    expect(result.approvalCenter.pendingApproval.some((i) => i.type === "payment_execution")).toBe(false);
    expect(result.approvalCenterMeta).toEqual({
      pendingApprovalTotal: 36,
      upcomingApprovalTotal: 0,
      startedByMeTotal: 0,
      handledByMeTotal: 0
    });
    expect(result.navBadgeCounts).toEqual({
      "/首页": 1,
      "/审批中心": 36
    });
  });

  it("supports global ApprovalDelegation for parallel-mode rounds in getWorkItems, getWorkbenchSummary, and getFundsPendingBusinessIdsInTransaction, and enforces actorRoleScopes + applicant self-review filtering", async () => {
    const now = new Date("2026-12-14T08:00:00Z");
    const parallelPaymentInstance = {
      id: "ap-par-pay",
      businessType: "payment_request",
      businessId: "pay-par-1",
      flowType: "payment.approve",
      status: "in_progress",
      currentNodeIndex: 0,
      applicantUserId: "u-applicant",
      createdAt: now,
      updatedAt: now,
      frozenNodes: [
        {
          protocolVersion: 1,
          executionMode: "parallel",
          name: "财务主管",
          mode: "any",
          roleKeys: ["finance_director"],
          roleScopesByRole: { finance_director: "global" },
          candidateUserIdsByRole: { finance_director: ["u-delegator"] },
          approvedRoleKeys: []
        },
        {
          protocolVersion: 1,
          executionMode: "parallel",
          name: "董事长",
          mode: "any",
          roleKeys: ["chairman"],
          roleScopesByRole: { chairman: "global" },
          candidateUserIdsByRole: { chairman: ["u-chair"] },
          approvedRoleKeys: []
        }
      ]
    };
    const scopeMismatchInstance = {
      id: "ap-scope-mismatch",
      businessType: "payment_request",
      businessId: "pay-scope-1",
      flowType: "payment.approve",
      status: "in_progress",
      currentNodeIndex: 0,
      applicantUserId: "u-applicant",
      createdAt: now,
      updatedAt: now,
      frozenNodes: [
        {
          name: "全局财务主管节点",
          mode: "any",
          roleKeys: ["finance_director"],
          roleScopesByRole: { finance_director: "global" },
          candidateUserIdsByRole: { finance_director: ["u-delegatee"] },
          approvedRoleKeys: []
        }
      ]
    };

    const prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "u-delegatee", isActive: true }),
        findMany: jest.fn().mockResolvedValue([
          { id: "u-delegatee", isActive: true, name: "被委托人" },
          { id: "u-delegator", isActive: true, name: "财务主管委托人" },
          { id: "u-applicant", isActive: true, name: "经办人" }
        ])
      },
      userPosition: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { userId?: unknown; projectId?: unknown } }) => {
          const uid = where.userId;
          const isDelegator = uid === "u-delegator" || (typeof uid === "object" && uid !== null && "in" in uid && (uid as { in: string[] }).in.includes("u-delegator"));
          if (isDelegator && where.projectId === null) {
            return [{ userId: "u-delegator", positionId: "pos-fd", projectId: null }];
          }
          if (uid === "u-delegatee" && where.projectId !== null) {
            // u-delegatee holds project-scoped finance_director & project_manager ONLY (NOT global!)
            return [
              { userId: "u-delegatee", positionId: "pos-fd", projectId: "p-1" },
              { userId: "u-delegatee", positionId: "pos-pm", projectId: "p-1" }
            ];
          }
          return [];
        })
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pos-fd", key: "finance_director" },
          { id: "pos-pm", key: "project_manager" }
        ])
      },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", name: "项目1", isActive: true }]) },
      contract: { findMany: jest.fn().mockResolvedValue([{ id: "c-1", projectId: "p-1", code: "HT-1", temporaryCode: null, name: "合同1" }]) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pay-par-1", projectId: "p-1", contractId: "c-1", code: "FK-PAR-1", requestedAmountCents: 90000n },
          { id: "pay-scope-1", projectId: "p-1", contractId: "c-1", code: "FK-SCOPE-1", requestedAmountCents: 10000n }
        ])
      },
      projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementVersion: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      generalProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: {
        findMany: jest.fn().mockResolvedValue([{ fromUserId: "u-delegator" }]),
        findFirst: jest.fn().mockResolvedValue(null)
      },
      approvalInstance: {
        findMany: jest.fn().mockImplementation(({ where }: { where?: { applicantUserId?: string } }) => {
          if (where?.applicantUserId) return [];
          return [parallelPaymentInstance, scopeMismatchInstance];
        })
      },
      $queryRaw: jest.fn().mockResolvedValue([])
    } as Record<string, unknown>;
    prisma.$transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma);

    const service = new MeService(prisma as never, {} as never);
    const workItems = await service.getWorkItems("u-delegatee");

    // 1. Parallel-mode global ApprovalDelegation surfaces ap-par-pay for u-delegatee!
    expect(workItems.approvalCenter.pendingApproval.map((i) => i.id)).toEqual(["approval:ap-par-pay"]);
    // 2. Project-scoped finance_director did NOT match global-scoped frozen node (ap-scope-mismatch)!

    // 4. getWorkbenchSummary / countApprovalTodos ALSO counts the parallel delegated round!
    const summary = await service.getWorkbenchSummary("u-delegatee");
    expect(summary.cards).toContainEqual(
      expect.objectContaining({ id: "approval_todo", count: 1 })
    );

    // 5. getFundsPendingBusinessIdsInTransaction ALSO includes pay-par-1 via parallel global delegation!
    const fundsIds = await service.getFundsPendingBusinessIdsInTransaction(
      prisma as never,
      "u-delegatee",
      ["p-1"],
      now,
      { remaining: () => 100, consume: () => undefined }
    );
    expect(fundsIds.contractPaymentIds).toContain("pay-par-1");
  });

  it("aggregates pending_review and returned PrincipalRepaymentBackfillRecord into home & funds todo with accountant isolation (#785)", async () => {
    const now = new Date("2026-12-14T04:00:00.000Z");
    const backfills = [
      {
        id: "prbf-pending-1",
        code: "HKBL-20261214-001",
        status: "pending_review",
        revision: 1,
        contributorNameSnapshot: "张总",
        amountYuan: new Prisma.Decimal("12000.0000"),
        paidOn: "2026-12-14",
        paymentChannel: "company",
        accountNameSnapshot: "甲建工公司",
        externalChannelLabel: null,
        thirdPartyPayeeEnabled: true,
        actualPayeeName: "深圳星辰商贸有限公司",
        createdByUserId: "u-cashier",
        createdAt: now,
        returnedAt: null,
        updatedAt: now,
        createdBy: { name: "梁出纳" }
      },
      {
        id: "prbf-returned-1",
        code: "HKBL-20261214-002",
        status: "returned",
        revision: 2,
        contributorNameSnapshot: "李工",
        amountYuan: new Prisma.Decimal("3500.0000"),
        paidOn: "2026-12-13",
        paymentChannel: "external_channel",
        accountNameSnapshot: null,
        externalChannelLabel: "体外代付",
        thirdPartyPayeeEnabled: false,
        actualPayeeName: null,
        createdByUserId: "u-cashier",
        createdAt: now,
        returnedAt: now,
        updatedAt: now,
        createdBy: { name: "梁出纳" }
      },
      {
        id: "prbf-returned-other",
        code: "HKBL-20261214-003",
        status: "returned",
        revision: 2,
        contributorNameSnapshot: "他人草稿",
        amountYuan: new Prisma.Decimal("999.0000"),
        paidOn: "2026-12-13",
        paymentChannel: "company",
        accountNameSnapshot: "甲建工公司",
        externalChannelLabel: null,
        thirdPartyPayeeEnabled: false,
        actualPayeeName: null,
        createdByUserId: "u-other-cashier",
        createdAt: now,
        returnedAt: now,
        updatedAt: now,
        createdBy: { name: "他出纳" }
      }
    ];
    const userPositionsByUser: Record<string, Array<{ positionId: string; projectId: string | null }>> = {
      "u-fd": [{ positionId: "pos-fd", projectId: null }],
      "u-cashier": [{ positionId: "pos-cashier", projectId: null }],
      "u-acc": [{ positionId: "pos-acc", projectId: null }]
    };
    const matchesSimple = (row: Record<string, unknown>, where: Record<string, unknown> = {}): boolean =>
      Object.entries(where).every(([key, value]) => {
        if (key === "OR") return (value as Array<Record<string, unknown>>).some((branch) => matchesSimple(row, branch));
        return row[key] === value;
      });

    const prisma = {
      $transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> => run(prisma),
      $queryRaw: jest.fn().mockResolvedValue([]),
      user: {
        findUnique: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve({ id: where.id, isActive: true })),
        findMany: jest.fn().mockResolvedValue([])
      },
      userPosition: {
        findMany: jest.fn(({ where }: { where: { userId?: string } }) =>
          Promise.resolve(userPositionsByUser[where.userId ?? ""] ?? [])
        )
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: {
        findMany: jest.fn(({ where }: { where?: { id?: { in?: string[] } } } = {}) => {
          const all = [
            { id: "pos-fd", key: "finance_director" },
            { id: "pos-cashier", key: "finance_staff" },
            { id: "pos-acc", key: "finance_accountant" }
          ];
          const ids = where?.id?.in;
          return Promise.resolve(ids ? all.filter((p) => ids.includes(p.id)) : all);
        })
      },
      project: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      archiveRecord: { findMany: jest.fn().mockResolvedValue([]) },
      contractSealTask: { findMany: jest.fn().mockResolvedValue([]) },
      contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurement: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      contractTakeoverConfirmationEvent: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundAccount: { findUnique: jest.fn().mockResolvedValue(null) },
      registeredFundTransfer: { findMany: jest.fn().mockResolvedValue([]) },
      projectCashReturnRegistration: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundAdvanceReceipt: { findMany: jest.fn().mockResolvedValue([]) },
      nonOperatingIncomeRegistration: { findMany: jest.fn().mockResolvedValue([]) },
      offlinePaidBackfillRecord: { findMany: jest.fn().mockResolvedValue([]) },
      principalRepaymentBackfillRecord: {
        findMany: jest.fn(({ where }: { where?: Record<string, unknown> }) =>
          Promise.resolve(backfills.filter((row) => matchesSimple(row as unknown as Record<string, unknown>, where)))
        )
      }
    };

    const service = new MeService(prisma as never, {} as never);

    const fdHome = await service.getWorkItems("u-fd");
    const fdFunds = await service.getFundsPendingWorkItems("u-fd");
    expect(fdHome.queues.pending.map((item) => item.id)).toEqual(["principal-repayment-backfill:prbf-pending-1:pending_review:1"]);
    expect(fdHome.groups?.find((g) => g.key === "review")?.count).toBe(1);
    expect(fdHome.navBadgeCounts).toEqual({ "/审批中心": 1 });
    expect(fdFunds.map((item) => item.id)).toEqual(["principal-repayment-backfill:prbf-pending-1:pending_review:1"]);

    const cashierHome = await service.getWorkItems("u-cashier");
    const cashierFunds = await service.getFundsPendingWorkItems("u-cashier");
    expect(cashierHome.queues.pending.map((item) => item.id)).toEqual(["principal-repayment-backfill:prbf-returned-1:returned:2"]);
    expect(cashierHome.groups?.find((g) => g.key === "supplement")?.count).toBe(1);
    expect(cashierHome.navBadgeCounts).toEqual({ "/首页": 1 });
    expect(cashierHome.navBadgeCounts?.["/审批中心"]).toBeUndefined();
    expect(cashierFunds.map((item) => item.id)).toEqual(["principal-repayment-backfill:prbf-returned-1:returned:2"]);

    // Finance accountant strictly sees zero backfill review/supplement todo items
    const accHome = await service.getWorkItems("u-acc");
    const accFunds = await service.getFundsPendingWorkItems("u-acc");
    expect(accHome.queues.pending).toEqual([]);
    expect(accFunds).toEqual([]);
  });

  it("serializes submittedAt, summary, handlerName, applicantName (with proxy distinction), and payeeName across approval and execution work items", async () => {
    const submittedAt = new Date("2026-12-01T08:30:00.000Z");
    const updatedAt = new Date("2026-12-10T10:00:00.000Z");
    const prisma = {
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "inst-pay-1",
            businessType: "payment_request",
            businessId: "pay-1",
            flowType: "payment.approve",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: [{ name: "项目经理审批", roleKeys: ["project_manager"], assignments: [] }],
            applicantUserId: "u-handler-1",
            createdAt: submittedAt,
            updatedAt
          },
          {
            id: "inst-spot-1",
            businessType: "spot_procurement_version",
            businessId: "sv-1",
            flowType: "spot_procurement.approve",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: [{ name: "项目经理审批", roleKeys: ["project_manager"], assignments: [] }],
            applicantUserId: "u-handler-1",
            createdAt: submittedAt,
            updatedAt
          },
          {
            id: "inst-exp-1",
            businessType: "expense_claim",
            businessId: "exp-1",
            flowType: "expense_claim.approve",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: [{ name: "项目经理审批", roleKeys: ["project_manager"], assignments: [] }],
            applicantUserId: "u-proxy-handler",
            createdAt: submittedAt,
            updatedAt
          },
          {
            id: "inst-adv-1",
            businessType: "temporary_contract_advance",
            businessId: "adv-1",
            flowType: "temporary_contract_advance.approve",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: [{ name: "项目经理审批", roleKeys: ["project_manager"], assignments: [] }],
            applicantUserId: "u-handler-1",
            createdAt: submittedAt,
            updatedAt
          }
        ])
      },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      generalProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "exp-1",
            projectId: "p-1",
            code: "FY-2026-001",
            reason: "现场临建抢修差旅报销",
            requestedAmountCents: 35000n,
            applicantNameSnapshot: "实际报销人张三",
            handledByNameSnapshot: "代填经办人李四",
            payeeNameSnapshot: "收款人张三",
            submittedAt,
            createdAt: submittedAt,
            claimType: "reimbursement",
            generalProcurementId: null,
            linkedProcurementKind: null,
            actualPurchaseBatchId: null,
            approvalInstanceId: "inst-exp-1",
            status: "approval_pending",
            loanFundingChannel: null,
            paymentSubject: null,
            companyPayableAmountCents: 35000n,
            fundedAmountCents: 0n,
            approvedAt: updatedAt,
            updatedAt
          }
        ])
      },
      temporaryContractAdvance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "adv-1",
            code: "ZFK-2026-001",
            projectId: "p-1",
            payeeNameSnapshot: "急付分包商A",
            expectedContractSummary: "主体钢筋劳务分包",
            urgencyReason: "春节前农民工工资急付",
            requestedAmountCents: 120000n,
            createdAt: submittedAt
          }
        ])
      },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pay-1",
            projectId: "p-1",
            contractId: "c-1",
            code: "FK-2026-001",
            paymentMatter: "2026年11月进度款",
            amountCalculationExplanation: null,
            requestedAmountCents: 500000n
          }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-1",
            projectId: "p-1",
            code: "HT-2026-001",
            temporaryCode: null,
            name: "一号楼土建分包合同",
            counterparty: "甲建筑劳务公司",
            voidedAt: null
          }
        ])
      },
      projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "sv-1",
            procurementId: "sp-1",
            reason: "地下室防水补料",
            note: null,
            totalAmountCents: 88000n,
            estimatedTotalAmount: null,
            supplierNameSnapshot: "乙建材商行",
            applicationNameSnapshot: "现场材料员王五",
            purchaserNameSnapshot: "采购经办赵六",
            submittedAt,
            createdAt: submittedAt
          }
        ])
      },
      spotProcurementLine: {
        findMany: jest.fn().mockResolvedValue([
          { versionId: "sv-1", materialName: "SBS防水卷材" },
          { versionId: "sv-1", materialName: "基层处理剂" },
          { versionId: "sv-1", materialName: "热熔胶" }
        ])
      },
      spotProcurement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "sp-1",
            projectId: "p-1",
            code: "LXCG-2026-001",
            supplierNameSnapshot: "乙建材商行"
          }
        ])
      },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", name: "测试一号工程项目", isActive: true }]) },
      projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "pm-1", name: "项目经理甲", isActive: true }),
        findMany: jest.fn().mockResolvedValue([
          { id: "u-handler-1", name: "经办人周七" },
          { id: "u-proxy-handler", name: "代填经办人李四" },
          { id: "pm-1", name: "项目经理甲" }
        ])
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([{ userId: "pm-1", projectId: "p-1", positionKey: "project_manager" }]) },
      position: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const service = new MeService(prisma as never, {} as never) as unknown as {
      approvalWorkItems(scopes: Array<{ projectId: string; roleKeys: string[] }>, userId: string, mode: string, evaluatedAt: Date): Promise<WorkItem[]>;
      expenseFundingWorkItems(scopes: Array<{ projectId: string; roleKeys: string[] }>, names: Map<string, string>, userId?: string): Promise<WorkItem[]>;
    };

    const pending = await service.approvalWorkItems(
      [{ projectId: "p-1", roleKeys: ["project_manager"] }],
      "pm-1",
      "pending",
      updatedAt
    );
    const serialized = JSON.parse(JSON.stringify(pending)) as WorkItem[];

    expect(serialized).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          businessType: "payment_request",
          submittedAt: submittedAt.toISOString(),
          summary: "一号楼土建分包合同 · 2026年11月进度款",
          payeeName: "甲建筑劳务公司",
          handlerName: "经办人周七",
          applicantName: "经办人周七"
        }),
        expect.objectContaining({
          businessType: "spot_procurement_version",
          submittedAt: submittedAt.toISOString(),
          summary: "地下室防水补料 · SBS防水卷材、基层处理剂等3项",
          payeeName: "乙建材商行",
          applicantName: "现场材料员王五",
          handlerName: "采购经办赵六"
        }),
        expect.objectContaining({
          businessType: "expense_claim",
          submittedAt: submittedAt.toISOString(),
          summary: "现场临建抢修差旅报销",
          payeeName: "收款人张三",
          applicantName: "实际报销人张三",
          handlerName: "代填经办人李四"
        }),
        expect.objectContaining({
          businessType: "temporary_contract_advance",
          submittedAt: submittedAt.toISOString(),
          summary: "主体钢筋劳务分包 · 春节前农民工工资急付",
          payeeName: "急付分包商A",
          handlerName: "经办人周七"
        })
      ])
    );

    (prisma.expenseClaim.findMany as jest.Mock).mockResolvedValueOnce([
      {
        id: "exp-1",
        projectId: "p-1",
        code: "FY-2026-001",
        reason: "现场临建抢修差旅报销",
        requestedAmountCents: 35000n,
        applicantNameSnapshot: "实际报销人张三",
        handledByNameSnapshot: "代填经办人李四",
        payeeNameSnapshot: "收款人张三",
        submittedAt,
        createdAt: submittedAt,
        claimType: "reimbursement",
        loanFundingChannel: null,
        paymentSubject: null,
        status: "approved_pending_payment",
        companyPayableAmountCents: 35000n,
        fundedAmountCents: 0n,
        approvedAt: updatedAt,
        updatedAt
      }
    ]);
    const fundingItems = await service.expenseFundingWorkItems(
      [{ projectId: "p-1", roleKeys: ["finance_staff"] }],
      new Map([["p-1", "测试一号工程项目"]]),
      "cashier-1"
    );
    expect(fundingItems).toEqual([
      expect.objectContaining({
        businessType: "expense_claim",
        submittedAt: submittedAt.toISOString(),
        summary: "现场临建抢修差旅报销",
        payeeName: "收款人张三",
        applicantName: "实际报销人张三",
        handlerName: "代填经办人李四"
      })
    ]);
  });

  it("attaches accurate progressBusinessType for contract takeover, seal, archive, and settlement archive work items", async () => {
    const now = new Date("2026-12-24T05:00:00.000Z");
    const prisma = {
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "tk-101",
            projectId: "proj-1",
            contractId: "con-1",
            contractVersionId: "cv-1",
            takeoverStatus: "pending_review",
            createdByUserId: "u-creator",
            historicalBalanceConfirmedAt: now,
            updatedAt: now
          }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "con-1",
            projectId: "proj-1",
            code: "HT-2026-101",
            temporaryCode: null,
            name: "桩基分包合同",
            counterparty: "中建基础",
            ownerUserId: "u-creator"
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-1",
            contractId: "con-1",
            status: "approved_pending_seal",
            amountCents: 800_000n,
            numericProtocolVersion: 1,
            contractGovernanceVersion: null,
            updatedAt: now
          }
        ])
      },
      contractSealTask: {
        findMany: jest.fn().mockResolvedValue([
          { contractVersionId: "cv-1", status: "pending_approval", handlerUserId: "u-creator" }
        ])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "set-101",
            projectId: "proj-1",
            contractId: "con-1",
            code: "JS-2026-101",
            periodLabel: "2026-12",
            amountCents: 300_000n,
            preparedByUserId: "u-creator",
            updatedAt: now
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "u-creator", name: "经办人甲" }])
      }
    };
    const service = new MeService(prisma as never, {} as never);
    const internals = service as unknown as {
      contractTakeoverWorkItems: (
        projectIds: string[],
        statuses: string[],
        projectNameById: ReadonlyMap<string, string>,
        currentNode: string,
        nextAction: string,
        tone: "warning" | "danger",
        options?: { idPrefix?: string }
      ) => Promise<Array<{ businessType?: string; progressBusinessType?: string; targetPath: string }>>;
      contractV1SealWorkItems: (
        scopes: Array<{ projectId: string; roleKeys: string[]; projectRoleKeys?: string[] }>,
        projectNameById: ReadonlyMap<string, string>
      ) => Promise<Array<{ businessType?: string; progressBusinessType?: string; targetPath: string }>>;
      settlementArchiveWorkItems: (
        projectIds: string[],
        statuses: string[],
        projectNameById: ReadonlyMap<string, string>,
        currentNode: string,
        nextAction: string,
        tone: "warning"
      ) => Promise<Array<{ businessType?: string; progressBusinessType?: string; targetPath: string }>>;
    };
    const projectNames = new Map([["proj-1", "测试项目"]]);

    const takeovers = await internals.contractTakeoverWorkItems(
      ["proj-1"],
      ["pending_review"],
      projectNames,
      "待合同部主管复核",
      "复核历史合同接管",
      "warning"
    );
    expect(takeovers[0]).toMatchObject({
      businessType: "contract_takeover",
      progressBusinessType: "takeover_review",
      targetPath: "/历史合同接管?takeoverId=tk-101"
    });

    const seals = await internals.contractV1SealWorkItems(
      [{ projectId: "proj-1", roleKeys: ["comprehensive_director"], projectRoleKeys: [] }],
      projectNames
    );
    expect(seals[0]).toMatchObject({
      businessType: "contract_version",
      progressBusinessType: "contract_seal",
      targetPath: "/合同管理/HT-2026-101"
    });

    const settlementArchives = await internals.settlementArchiveWorkItems(
      ["proj-1"],
      ["pending_archive_confirm"],
      projectNames,
      "待合同部主管确认归档",
      "确认结算归档",
      "warning"
    );
    expect(settlementArchives[0]).toMatchObject({
      businessType: "settlement",
      progressBusinessType: "settlement_archive",
      targetPath: "/结算管理/JS-2026-101"
    });
  });

  it("bypasses 20s me-read-cache when { fresh: true } is passed to getWorkItems and getWorkItemNotices", async () => {
    let pendingCleared = false;
    const now = new Date("2026-12-25T08:00:00.000Z");
    const prisma: Record<string, unknown> = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ name: "董事长甲", isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "u-staff", name: "经办人" }, { id: "u-chair", name: "董事长甲" }])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ projectId: null, positionId: "pos-chair" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-chair", key: "chairman" }])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", name: "一号项目", isActive: true }]) },
      approvalInstance: {
        findMany: jest.fn().mockImplementation(async () =>
          pendingCleared
            ? []
            : [
                {
                  id: "ap-fresh-1",
                  businessType: "payment_request",
                  businessId: "pay-fresh-1",
                  flowType: "payment.approve",
                  status: "in_progress",
                  currentNodeIndex: 0,
                  applicantUserId: "u-staff",
                  createdAt: now,
                  updatedAt: now,
                  frozenNodes: [{ name: "董事长审批", mode: "any", roleKeys: ["chairman"], approvedRoleKeys: [] }]
                }
              ]
        )
      },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-1", projectId: "p-1", code: "HT-1", temporaryCode: null, name: "合同1" }
        ])
      },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pay-fresh-1", projectId: "p-1", contractId: "c-1", code: "FK-FRESH-1", requestedAmountCents: 100_000n }
        ])
      },
      projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementVersion: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    prisma.$transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma);
    enableMeReadCacheForClient(prisma);

    try {
      const service = new MeService(prisma as never, {} as never);
      const first = await service.getWorkItems("u-chair");
      expect(first.approvalCenter.pendingApproval.map((i) => i.id)).toEqual(["approval:ap-fresh-1"]);

      // Mutate backing data without invalidating epoch; default call still hits 20s cache
      pendingCleared = true;
      const callsBeforeCached = (prisma.approvalInstance as { findMany: jest.Mock }).findMany.mock.calls.length;
      const cached = await service.getWorkItems("u-chair");
      expect(cached.approvalCenter.pendingApproval.map((i) => i.id)).toEqual(["approval:ap-fresh-1"]);
      expect((prisma.approvalInstance as { findMany: jest.Mock }).findMany.mock.calls.length).toBe(callsBeforeCached);

      // Fresh call bypasses cache and reads new DB state
      const fresh = await service.getWorkItems("u-chair", { fresh: true });
      expect((prisma.approvalInstance as { findMany: jest.Mock }).findMany.mock.calls.length).toBeGreaterThan(callsBeforeCached);
      expect(fresh.approvalCenter.pendingApproval).toEqual([]);

      // Notice endpoint also honors fresh bypass
      const noticesFirst = await service.getWorkItemNotices("u-chair", 0);
      const callsBeforeNoticeFresh = (prisma.approvalInstance as { findMany: jest.Mock }).findMany.mock.calls.length;
      const noticesCached = await service.getWorkItemNotices("u-chair", 0);
      expect(noticesCached.generatedAt).toBe(noticesFirst.generatedAt);
      expect((prisma.approvalInstance as { findMany: jest.Mock }).findMany.mock.calls.length).toBe(callsBeforeNoticeFresh);

      await service.getWorkItemNotices("u-chair", 0, { fresh: true });
      expect((prisma.approvalInstance as { findMany: jest.Mock }).findMany.mock.calls.length).toBeGreaterThan(callsBeforeNoticeFresh);
    } finally {
      invalidateMeReadCache({ client: prisma });
    }
  });

  it("emits deterministic dutyStepKey & nodeIndex that change across dual-hatted serial steps and encodes special document codes", async () => {
    const now = new Date("2026-12-25T08:00:00.000Z");
    let step = 0;
    const makeInstances = () => [
      {
        id: "ap-dual-1",
        businessType: "payment_request",
        businessId: "pay-special",
        flowType: "payment.approve",
        status: "in_progress",
        currentNodeIndex: step === 0 ? 0 : 1,
        applicantUserId: "u-staff",
        createdAt: now,
        updatedAt: now,
        frozenNodes: [
          {
            name: "财务主管",
            mode: "any",
            roleKeys: ["finance_director"],
            approvedRoleKeys: step === 0 ? [] : ["finance_director"]
          },
          {
            name: "董事长/总经理",
            mode: "any",
            roleKeys: ["chairman", "general_manager"],
            approvedRoleKeys: []
          }
        ]
      },
      {
        id: "ap-contract-code",
        businessType: "contract_version",
        businessId: "cv-special",
        flowType: "contract.approve",
        status: "in_progress",
        currentNodeIndex: 0,
        applicantUserId: "u-staff",
        createdAt: now,
        updatedAt: now,
        frozenNodes: [{ name: "董事长/总经理", mode: "any", roleKeys: ["chairman"], approvedRoleKeys: [] }]
      },
      {
        id: "ap-settlement-code",
        businessType: "settlement",
        businessId: "st-special",
        flowType: "settlement.governed.approve",
        status: "in_progress",
        currentNodeIndex: 0,
        applicantUserId: "u-staff",
        createdAt: now,
        updatedAt: now,
        frozenNodes: [{ name: "财务主管", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [] }]
      }
    ];
    const prisma: Record<string, unknown> = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ name: "兼岗审批人", isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "u-staff", name: "经办人" }, { id: "u-dual", name: "兼岗审批人" }])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([
          { projectId: null, positionId: "pos-fd" },
          { projectId: null, positionId: "pos-chair" }
        ])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pos-fd", key: "finance_director" },
          { id: "pos-chair", key: "chairman" }
        ])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", name: "一号项目", isActive: true }]) },
      approvalInstance: { findMany: jest.fn().mockImplementation(async () => makeInstances()) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pay-special", projectId: "p-1", contractId: "c-special", code: "FK/2026 #1", requestedAmountCents: 10000n, paymentMatter: "进度款" }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "cv-special", contractId: "c-special", amountCents: 50000n, status: "in_approval", numericProtocolVersion: 1 }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-special", projectId: "p-1", code: "HT/2026 #1", temporaryCode: null, name: "特种施工合同", counterparty: "合作单位" }
        ])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "st-special", projectId: "p-1", contractId: "c-special", code: "JS/2026 #1", periodLabel: "一期", amountCents: 20000n }
        ])
      },
      projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementVersion: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    prisma.$transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma);

    const service = new MeService(prisma as never, {} as never);
    const before = await service.getWorkItems("u-dual");
    const payBefore = before.approvalCenter.pendingApproval.find((i) => i.id === "approval:ap-dual-1");
    expect(payBefore).toMatchObject({
      nodeIndex: 0,
      targetPath: "/付款管理/FK%2F2026%20%231"
    });
    expect(before.approvalCenter.pendingApproval.find((i) => i.id === "approval:ap-contract-code")?.targetPath).toBe(
      "/合同管理/HT%2F2026%20%231"
    );
    expect(before.approvalCenter.pendingApproval.find((i) => i.id === "approval:ap-settlement-code")?.targetPath).toBe(
      "/结算管理/JS%2F2026%20%231"
    );

    step = 1;
    const after = await service.getWorkItems("u-dual");
    const payAfter = after.approvalCenter.pendingApproval.find((i) => i.id === "approval:ap-dual-1");
    expect(payAfter?.nodeIndex).toBe(1);
    expect(payBefore?.dutyStepKey).toBeTruthy();
    expect(payAfter?.dutyStepKey).toBeTruthy();
    expect(payAfter?.dutyStepKey).not.toBe(payBefore?.dutyStepKey);
  });

  it("tags settlement-generation-retry and takeover-continuation:contract as supplement (B-2) and filters voided contracts in contractArchiveWorkItems (B-4)", async () => {
    const now = new Date("2026-12-25T08:00:00.000Z");
    const prisma: Record<string, unknown> = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ name: "合同主管", isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "u-dir", name: "合同主管" }])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ projectId: null, positionId: "pos-cd" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-cd", key: "contract_director" }])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", name: "一号项目", isActive: true }]) },
      settlement: {
        findMany: jest.fn().mockImplementation(async ({ where }: { where?: { status?: string | { in?: string[] } } }) =>
          where?.status === "pending_generation"
            ? [{ id: "st-retry-1", projectId: "p-1", contractId: "c-1", code: "JS-RETRY-1", periodLabel: "一期", amountCents: 10000n, updatedAt: now }]
            : []
        ),
        groupBy: jest.fn().mockResolvedValue([])
      },
      settlementSignedDocumentGenerationClaim: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: {
        findMany: jest.fn().mockImplementation(async ({ where }: { where?: { takeoverStatus?: string } }) =>
          where?.takeoverStatus === "confirmed"
            ? [{ id: "tk-1", projectId: "p-1", contractId: "c-1", contractVersionId: "cv-1", confirmedAt: now }]
            : []
        )
      },
      contractTakeoverConfirmationEvent: {
        findMany: jest.fn().mockResolvedValue([
          {
            takeoverId: "tk-1",
            responseSnapshot: {
              schemaVersion: 1,
              revision: 1,
              assignments: {
                contract: "u-dir",
                finance: "u-fin",
                supervisor: "u-sup"
              }
            }
          }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([]),
        groupBy: jest.fn().mockResolvedValue([])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-1", projectId: "p-1", code: "HT-1", temporaryCode: null, name: "一号合同", counterparty: "乙方", ownerUserId: "u-dir" }
        ])
      },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementVersion: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    prisma.$transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma);

    const service = new MeService(prisma as never, {} as never);
    const workItems = await service.getWorkItems("u-dir");

    const retryItem = workItems.queues.pending.find((i) => i.id === "settlement-generation-retry:st-retry-1");
    const takeoverContItem = workItems.queues.pending.find((i) => i.id === "takeover-continuation:tk-1:contract");
    expect(retryItem?.actionGroup).toBe("supplement");
    expect(takeoverContItem?.actionGroup).toBe("supplement");
    expect(workItems.approvalCenter.pendingApproval.map((i) => i.id)).not.toContain("settlement-generation-retry:st-retry-1");
    expect(workItems.approvalCenter.pendingApproval.map((i) => i.id)).not.toContain("takeover-continuation:tk-1:contract");

    // B-4: contractArchiveWorkItems must query contracts with voidedAt: null
    const internals = service as unknown as {
      contractArchiveWorkItems: (
        projectIds: string[],
        statuses: string[],
        projectNameById: ReadonlyMap<string, string>,
        currentNode: string,
        nextAction: string,
        tone: "warning"
      ) => Promise<WorkItem[]>;
    };
    (prisma.contract as { findMany: jest.Mock }).findMany.mockClear();
    await internals.contractArchiveWorkItems(
      ["p-1"],
      ["pending_archive_confirm"],
      new Map([["p-1", "一号项目"]]),
      "确认合同归档",
      "确认后合同版本生效",
      "warning"
    );
    expect((prisma.contract as { findMany: jest.Mock }).findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { projectId: { in: ["p-1"] }, voidedAt: null }
      })
    );
  });

  it("populates bilateral payerName and payeeName across payment, contract/settlement, expense claim (company & public_cash), temporary advance, and company transfer work items", async () => {
    const submittedAt = new Date("2026-12-26T08:00:00.000Z");
    const updatedAt = new Date("2026-12-26T09:00:00.000Z");
    const prisma = {
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "inst-pay-1",
            businessType: "payment_request",
            businessId: "pay-1",
            flowType: "payment.approve",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: [{ name: "项目经理审批", roleKeys: ["project_manager"], assignments: [] }],
            applicantUserId: "u-handler",
            createdAt: submittedAt,
            updatedAt
          },
          {
            id: "inst-contract-1",
            businessType: "contract_version",
            businessId: "ver-1",
            flowType: "contract.approve",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: [{ name: "项目经理审批", roleKeys: ["project_manager"], assignments: [] }],
            applicantUserId: "u-handler",
            createdAt: submittedAt,
            updatedAt
          },
          {
            id: "inst-settlement-1",
            businessType: "settlement",
            businessId: "set-1",
            flowType: "settlement.governed.approve",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: [{ name: "项目经理审批", roleKeys: ["project_manager"], assignments: [] }],
            applicantUserId: "u-handler",
            createdAt: submittedAt,
            updatedAt
          },
          {
            id: "inst-exp-co",
            businessType: "expense_claim",
            businessId: "exp-co",
            flowType: "expense_claim.approve",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: [{ name: "项目经理审批", roleKeys: ["project_manager"], assignments: [] }],
            applicantUserId: "u-handler",
            createdAt: submittedAt,
            updatedAt
          },
          {
            id: "inst-exp-cash",
            businessType: "expense_claim",
            businessId: "exp-cash",
            flowType: "expense_claim.approve",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: [{ name: "项目经理审批", roleKeys: ["project_manager"], assignments: [] }],
            applicantUserId: "u-handler",
            createdAt: submittedAt,
            updatedAt
          },
          {
            id: "inst-adv-1",
            businessType: "temporary_contract_advance",
            businessId: "adv-1",
            flowType: "temporary_contract_advance.approve",
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: [{ name: "项目经理审批", roleKeys: ["project_manager"], assignments: [] }],
            applicantUserId: "u-handler",
            createdAt: submittedAt,
            updatedAt
          }
        ])
      },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      generalProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "exp-co",
            projectId: "p-1",
            code: "FY-CO-01",
            reason: "现场材料零星采购",
            requestedAmountCents: 25000n,
            paymentSubject: "company",
            paymentSubjectNameSnapshot: "云南建工二分公司",
            loanFundingChannel: null,
            companyEntityNameSnapshot: "云南建工总公司",
            applicantNameSnapshot: "申请人甲",
            handledByNameSnapshot: "经办人乙",
            payeeNameSnapshot: "五金商行",
            submittedAt,
            createdAt: submittedAt,
            claimType: "incidental_expense",
            generalProcurementId: null,
            linkedProcurementKind: null,
            actualPurchaseBatchId: null,
            approvalInstanceId: "inst-exp-co",
            status: "approval_pending",
            companyPayableAmountCents: 25000n,
            fundedAmountCents: 0n,
            approvedAt: updatedAt,
            updatedAt
          },
          {
            id: "exp-cash",
            projectId: "p-1",
            code: "FY-CASH-01",
            reason: "出差住宿报销",
            requestedAmountCents: 12000n,
            paymentSubject: "public_cash",
            paymentSubjectNameSnapshot: null,
            loanFundingChannel: null,
            companyEntityNameSnapshot: null,
            applicantNameSnapshot: "报销人王五",
            handledByNameSnapshot: "报销人王五",
            payeeNameSnapshot: null,
            submittedAt,
            createdAt: submittedAt,
            claimType: "reimbursement",
            generalProcurementId: null,
            linkedProcurementKind: null,
            actualPurchaseBatchId: null,
            approvalInstanceId: "inst-exp-cash",
            status: "approval_pending",
            companyPayableAmountCents: 12000n,
            fundedAmountCents: 0n,
            approvedAt: updatedAt,
            updatedAt
          }
        ])
      },
      temporaryContractAdvance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "adv-1",
            code: "ZFK-2026-009",
            projectId: "p-1",
            payerCompanyNameSnapshot: "云南建工总公司",
            payeeNameSnapshot: "应急施工班组",
            expectedContractSummary: "临电施工合同",
            urgencyReason: "抢工急付",
            requestedAmountCents: 80000n,
            approvedAmountCents: 80000n,
            paidAmountCents: 0n,
            applicantUserId: "u-handler",
            createdAt: submittedAt,
            updatedAt
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ver-1",
            contractId: "c-1",
            amountCents: 500000n,
            numericProtocolVersion: 1,
            status: "in_approval",
            signingSubjectType: "our_company",
            companyEntityNameSnapshot: "云南建工总公司",
            affiliateNameSnapshot: null,
            documentContentRevision: 1,
            documentContentFingerprint: "fp-1"
          }
        ])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "set-1",
            projectId: "p-1",
            contractId: "c-1",
            code: "JS-2026-009",
            periodLabel: "12月进度结算",
            amountCents: 180000n
          }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pay-1",
            projectId: "p-1",
            contractId: "c-1",
            affiliateContractFactId: null,
            code: "FK-2026-009",
            paymentMatter: "12月进度款",
            amountCalculationExplanation: null,
            requestedAmountCents: 150000n
          }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-1",
            projectId: "p-1",
            code: "HT-2026-009",
            temporaryCode: null,
            name: "主体劳务分包合同",
            companyEntityName: "云南建工总公司",
            counterparty: "甲劳务有限公司",
            voidedAt: null
          }
        ])
      },
      companyTransfer: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "tr-1",
            code: "HZ-2026-009",
            reason: "子公司往来调拨",
            status: "submitted",
            amountCents: 300000n,
            frozenParties: {
              sourceCompany: { name: "转出公司甲" },
              destinationCompany: { name: "转入公司乙" }
            },
            sourceProjectId: "p-1",
            destinationProjectId: null,
            requiresParallelRepaymentApproval: false,
            createdAt: submittedAt
          }
        ])
      },
      projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementVersion: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementLine: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", name: "测试工程项目", isActive: true }]) },
      projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "pm-1", name: "项目经理", isActive: true }),
        findMany: jest.fn().mockResolvedValue([
          { id: "u-handler", name: "经办人周七" },
          { id: "pm-1", name: "项目经理" }
        ])
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([{ userId: "pm-1", projectId: "p-1", positionKey: "project_manager" }]) },
      position: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const service = new MeService(prisma as never, {} as never) as unknown as {
      approvalWorkItems(scopes: Array<{ projectId: string; roleKeys: string[] }>, userId: string, mode: string, evaluatedAt: Date): Promise<WorkItem[]>;
      temporaryContractAdvanceExecutionWorkItems(scopes: Array<{ projectId: string; roleKeys: string[] }>, names: Map<string, string>): Promise<WorkItem[]>;
      startedCompanyTransferWorkItems(userId: string, names: Map<string, string>): Promise<WorkItem[]>;
    };

    const pending = await service.approvalWorkItems(
      [{ projectId: "p-1", roleKeys: ["project_manager"] }],
      "pm-1",
      "pending",
      updatedAt
    );

    expect(pending).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          businessType: "payment_request",
          payerName: "云南建工总公司",
          payeeName: "甲劳务有限公司"
        }),
        expect.objectContaining({
          businessType: "contract_version",
          payerName: "云南建工总公司",
          payeeName: "甲劳务有限公司"
        }),
        expect.objectContaining({
          businessType: "settlement",
          payerName: "云南建工总公司",
          payeeName: "甲劳务有限公司"
        }),
        expect.objectContaining({
          businessType: "expense_claim",
          businessId: "exp-co",
          payerName: "云南建工二分公司",
          payeeName: "五金商行"
        }),
        expect.objectContaining({
          businessType: "expense_claim",
          businessId: "exp-cash",
          payerName: "公共现金",
          payeeName: "报销人王五"
        }),
        expect.objectContaining({
          businessType: "temporary_contract_advance",
          payerName: "云南建工总公司",
          payeeName: "应急施工班组"
        })
      ])
    );

    const advanceExecItems = await service.temporaryContractAdvanceExecutionWorkItems(
      [{ projectId: "p-1", roleKeys: ["finance_staff"] }],
      new Map([["p-1", "测试工程项目"]])
    );
    expect(advanceExecItems).toEqual([
      expect.objectContaining({
        businessType: "temporary_contract_advance",
        payerName: "云南建工总公司",
        payeeName: "应急施工班组"
      })
    ]);

    const startedTransfers = await service.startedCompanyTransferWorkItems(
      "u-handler",
      new Map([["p-1", "测试工程项目"]])
    );
    expect(startedTransfers).toEqual([
      expect.objectContaining({
        businessType: "company_transfer",
        payerName: "转出公司甲",
        payeeName: "转入公司乙"
      })
    ]);
  });

  it("enriches WorkItem summaryTags, purchaserName, businessTypeLabel, and structured summaries in O(1) batched queries", async () => {
    const submittedAt = new Date("2026-12-27T02:00:00.000Z");
    const updatedAt = new Date("2026-12-27T03:00:00.000Z");
    const node = [{ name: "项目经理审批", roleKeys: ["project_manager"], assignments: [] }];
    const spotPaymentLineFindMany = jest.fn().mockResolvedValue([
      { paymentId: "sp-pay-1", procurementLineId: "spl-1", expectedInvoiceCondition: "no_invoice", vatRateLabelSnapshot: null },
      { paymentId: "sp-pay-1", procurementLineId: "spl-2", expectedInvoiceCondition: "no_invoice", vatRateLabelSnapshot: null }
    ]);
    const expenseClaimLineFindMany = jest.fn().mockResolvedValue([
      { expenseClaimId: "exp-reimb", evidenceType: "invoice", receiptCount: 2, expenseCategory: "交通费" },
      { expenseClaimId: "exp-reimb", evidenceType: "invoice", receiptCount: 1, expenseCategory: "餐饮费" },
      { expenseClaimId: "exp-inc", evidenceType: "invoice", receiptCount: 1, expenseCategory: "零星维修" },
      { expenseClaimId: "exp-inc", evidenceType: "none", receiptCount: 0, expenseCategory: "搬运费" }
    ]);
    const prisma = {
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          { id: "inst-cv", businessType: "contract_version", businessId: "cv-change", flowType: "contract.approve", status: "in_progress", currentNodeIndex: 0, frozenNodes: node, applicantUserId: "u-handler", createdAt: submittedAt, updatedAt },
          { id: "inst-ext", businessType: "external_contract_application", businessId: "ext-1", flowType: "external_contract_outside", status: "in_progress", currentNodeIndex: 0, frozenNodes: node, applicantUserId: "u-handler", createdAt: submittedAt, updatedAt },
          { id: "inst-set", businessType: "settlement", businessId: "set-aff", flowType: "settlement.governed.approve", status: "in_progress", currentNodeIndex: 0, frozenNodes: node, applicantUserId: "u-handler", createdAt: submittedAt, updatedAt },
          { id: "inst-pay", businessType: "payment_request", businessId: "pay-due", flowType: "payment.approve", status: "in_progress", currentNodeIndex: 0, frozenNodes: node, applicantUserId: "u-handler", createdAt: submittedAt, updatedAt },
          { id: "inst-spv", businessType: "spot_procurement_version", businessId: "sp-ver-1", flowType: "spot_procurement.approve", status: "in_progress", currentNodeIndex: 0, frozenNodes: node, applicantUserId: "u-handler", createdAt: submittedAt, updatedAt },
          { id: "inst-spp", businessType: "spot_procurement_payment", businessId: "sp-pay-1", flowType: "spot_procurement.payment.approve", status: "in_progress", currentNodeIndex: 0, frozenNodes: node, applicantUserId: "u-handler", createdAt: submittedAt, updatedAt },
          { id: "inst-exp-reimb", businessType: "expense_claim", businessId: "exp-reimb", flowType: "expense_claim.approve", status: "in_progress", currentNodeIndex: 0, frozenNodes: node, applicantUserId: "u-handler", createdAt: submittedAt, updatedAt },
          { id: "inst-exp-inc", businessType: "expense_claim", businessId: "exp-inc", flowType: "expense_claim.approve", status: "in_progress", currentNodeIndex: 0, frozenNodes: node, applicantUserId: "u-handler", createdAt: submittedAt, updatedAt },
          { id: "inst-exp-loan", businessType: "expense_claim", businessId: "exp-loan", flowType: "expense_claim.approve", status: "in_progress", currentNodeIndex: 0, frozenNodes: node, applicantUserId: "u-handler", createdAt: submittedAt, updatedAt },
          { id: "inst-gp", businessType: "general_procurement", businessId: "gp-1", flowType: "general_procurement.approve", status: "in_progress", currentNodeIndex: 0, frozenNodes: node, applicantUserId: "u-handler", createdAt: submittedAt, updatedAt },
          { id: "inst-tca", businessType: "temporary_contract_advance", businessId: "tca-1", flowType: "temporary_contract_advance.approve", status: "in_progress", currentNodeIndex: 0, frozenNodes: node, applicantUserId: "u-handler", createdAt: submittedAt, updatedAt }
        ])
      },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      generalProcurement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "gp-1",
            code: "ZHCG-2026-09",
            projectId: null,
            companyNameSnapshot: "云南建工总公司",
            applicantNameSnapshot: "综合专员刘一",
            category: "office_supplies",
            reason: "总部文具补采",
            requestedAmountCents: 6800n,
            estimatedAmount: null,
            requestProtocolVersion: 1,
            lines: [
              { id: "l1", name: "打印纸" },
              { id: "l2", name: "订书机" }
            ],
            createdAt: submittedAt
          }
        ])
      },
      externalContractApplication: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ext-1",
            projectId: "p-1",
            applicationCode: "BW-2026-09",
            applicationType: "outside",
            contractTypeKey: "material_purchase",
            contractName: "商混供应表外合同",
            summary: "地下室顶板C35商混",
            taxRateBps: 1300,
            affiliateNameSnapshot: "表外总包单位",
            companyEntityNameSnapshot: "云南建工总公司",
            counterpartyName: "昆明商混站",
            amountCents: 450000n
          }
        ])
      },
      temporaryContractAdvance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "tca-1",
            code: "ZFK-2026-09",
            projectId: "p-1",
            payerCompanyNameSnapshot: "云南建工总公司",
            payeeNameSnapshot: "抢险队",
            expectedContractSummary: "临水临电合同",
            urgencyReason: "停水应急",
            requestedAmountCents: 50000n,
            createdAt: submittedAt
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) => {
          const all = [
            {
              id: "cv-change",
              contractId: "c-mat",
              amountCents: 420000n,
              numericProtocolVersion: 1,
              status: "in_approval",
              signingSubjectType: "our_company",
              settlementMode: "settlement_required",
              companyEntityNameSnapshot: "云南建工总公司",
              affiliateNameSnapshot: null,
              changeType: "change",
              changeDirection: "decrease",
              changeReason: "取消屋面钢架",
              invoiceType: "vat_general",
              defaultTaxRatePercent: "3.000000",
              documentContentRevision: 1,
              documentContentFingerprint: "fp-1"
            },
            {
              id: "cv-aff",
              contractId: "c-aff",
              signingSubjectType: "affiliate",
              settlementMode: "settlement_required",
              companyEntityNameSnapshot: null,
              affiliateNameSnapshot: "表外施工总包"
            },
            {
              id: "cv-due",
              contractId: "c-due",
              signingSubjectType: "our_company",
              settlementMode: "direct_payment",
              companyEntityNameSnapshot: "云南建工总公司",
              affiliateNameSnapshot: null
            }
          ];
          return all.filter((row) => where.id.in.includes(row.id));
        })
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "set-aff", projectId: "p-1", contractId: "c-aff", contractVersionId: "cv-aff", code: "JS-AFF-01", periodLabel: "12月设备结算", amountCents: 90000n }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pay-due", projectId: "p-1", contractId: "c-due", contractVersionId: "cv-due", settlementId: null, affiliateContractFactId: null, sourceType: "contract_due", paymentSubjectType: "our_company", code: "FK-DUE-01", paymentMatter: "年度检测直付", amountCalculationExplanation: null, requestedAmountCents: 60000n }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-mat", projectId: "p-1", code: "HT-MAT", temporaryCode: null, name: "钢材采购合同", contractTypeKey: "material_purchase", companyEntityName: "云南建工总公司", counterparty: "钢材供应商", voidedAt: null },
          { id: "c-aff", projectId: "p-1", code: "HT-AFF", temporaryCode: null, name: "挖机租赁合同", contractTypeKey: "equipment_rental", companyEntityName: "核算公司", counterparty: "机械租赁方", voidedAt: null },
          { id: "c-due", projectId: "p-1", code: "HT-DUE", temporaryCode: null, name: "第三方检测合同", contractTypeKey: "other", companyEntityName: "云南建工总公司", counterparty: "质检机构", voidedAt: null }
        ])
      },
      spotProcurementVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "sp-ver-1",
            procurementId: "sp-1",
            reason: "道路修补辅材",
            note: null,
            totalAmountCents: 32000n,
            estimatedTotalAmount: null,
            supplierNameSnapshot: "路桥建材店",
            applicationNameSnapshot: "工长陈二",
            purchaserNameSnapshot: "采购员周三",
            submittedAt,
            createdAt: submittedAt
          }
        ])
      },
      spotProcurement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "sp-1", projectId: "p-1", code: "LXCG-09", supplierNameSnapshot: "路桥建材店" }
        ])
      },
      spotProcurementLine: {
        findMany: jest.fn().mockResolvedValue([
          { id: "spl-1", versionId: "sp-ver-1", materialName: "沥青", invoiceMode: "invoice", invoiceType: "vat_general", vatRateLabelSnapshot: "3%" },
          { id: "spl-2", versionId: "sp-ver-1", materialName: "碎石", invoiceMode: "invoice", invoiceType: "vat_general", vatRateLabelSnapshot: "3%" }
        ])
      },
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "sp-pay-1",
            projectId: "p-1",
            procurementId: "sp-1",
            procurementVersionId: "sp-ver-1",
            code: "LXFK-09",
            settlementAmountCents: 32000n,
            payerCompanyNameSnapshot: "云南建工总公司",
            payerAccountKind: "company",
            originalDebtorCompanyName: null,
            payeeNameSnapshot: "路桥建材店",
            merchantNameSnapshot: null,
            paymentNote: "紧急路面修补",
            submittedAt,
            createdAt: submittedAt
          }
        ])
      },
      spotProcurementPaymentLine: { findMany: spotPaymentLineFindMany },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "exp-reimb",
            projectId: null,
            code: "BX-HQ-09",
            reason: "总部外出交通报销",
            requestedAmountCents: 18000n,
            paymentSubject: "company",
            paymentSubjectNameSnapshot: "云南建工总公司",
            loanFundingChannel: null,
            companyEntityNameSnapshot: "云南建工总公司",
            applicantNameSnapshot: "报销员甲",
            handledByNameSnapshot: "报销员甲",
            payeeNameSnapshot: null,
            submittedAt,
            createdAt: submittedAt,
            claimType: "reimbursement",
            generalProcurementId: null,
            linkedProcurementKind: null,
            actualPurchaseBatchId: null,
            approvalInstanceId: "inst-exp-reimb",
            status: "approval_pending"
          },
          {
            id: "exp-inc",
            projectId: "p-1",
            code: "LXFY-09",
            reason: "现场临时清淤",
            requestedAmountCents: 22000n,
            paymentSubject: "company",
            paymentSubjectNameSnapshot: "云南建工总公司",
            loanFundingChannel: null,
            companyEntityNameSnapshot: "云南建工总公司",
            applicantNameSnapshot: "经办人乙",
            handledByNameSnapshot: "经办人乙",
            payeeNameSnapshot: "清淤个体户",
            submittedAt,
            createdAt: submittedAt,
            claimType: "incidental_expense",
            generalProcurementId: null,
            linkedProcurementKind: null,
            actualPurchaseBatchId: null,
            approvalInstanceId: "inst-exp-inc",
            status: "approval_pending"
          },
          {
            id: "exp-loan",
            projectId: null,
            code: "JK-HQ-09",
            reason: "投标保证金备用金",
            requestedAmountCents: 50000n,
            paymentSubject: null,
            paymentSubjectNameSnapshot: null,
            loanFundingChannel: "public_cash",
            companyEntityNameSnapshot: null,
            applicantNameSnapshot: "借款人丙",
            handledByNameSnapshot: "借款人丙",
            payeeNameSnapshot: null,
            submittedAt,
            createdAt: submittedAt,
            claimType: "loan",
            generalProcurementId: null,
            linkedProcurementKind: null,
            actualPurchaseBatchId: null,
            approvalInstanceId: "inst-exp-loan",
            status: "approval_pending"
          }
        ])
      },
      expenseClaimLine: { findMany: expenseClaimLineFindMany },
      projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", name: "示范项目", isActive: true }]) },
      projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "pm-1", name: "项目经理", isActive: true }),
        findMany: jest.fn().mockResolvedValue([
          { id: "u-handler", name: "经办人周七" },
          { id: "pm-1", name: "项目经理" }
        ])
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ userId: "pm-1", projectId: null, positionId: "pos-pm" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([{ userId: "pm-1", projectId: "p-1", positionKey: "project_manager" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-pm", key: "project_manager" }]) }
    };

    const service = new MeService(prisma as never, {} as never) as unknown as {
      approvalWorkItems(scopes: Array<{ projectId: string; roleKeys: string[] }>, userId: string, mode: string, evaluatedAt: Date): Promise<WorkItem[]>;
    };
    const items = await service.approvalWorkItems(
      [{ projectId: "p-1", roleKeys: ["project_manager"] }],
      "pm-1",
      "pending",
      updatedAt
    );

    expect(items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          businessType: "contract_version",
          businessTypeLabel: "合同审批",
          summary: "【变更·调减】钢材采购合同 · 取消屋面钢架",
          summaryTags: ["表内", "材料采购", "重大变更·调减", "普票 3%"]
        }),
        expect.objectContaining({
          businessType: "external_contract_application",
          businessTypeLabel: "表外合同审批",
          summary: "商混供应表外合同 · 地下室顶板C35商混",
          summaryTags: ["表外", "材料采购", "税率 13%"]
        }),
        expect.objectContaining({
          businessType: "settlement",
          payerName: "表外施工总包",
          summaryTags: ["表外", "设备租赁"]
        }),
        expect.objectContaining({
          businessType: "payment_request",
          summaryTags: ["按约直付", "表内", "直接付款合同"]
        }),
        expect.objectContaining({
          businessType: "spot_procurement_version",
          purchaserName: "采购员周三",
          applicantName: "工长陈二",
          summaryTags: ["普票 3%"]
        }),
        expect.objectContaining({
          businessType: "spot_procurement_payment",
          purchaserName: "采购员周三",
          summary: "沥青、碎石 · 紧急路面修补",
          summaryTags: ["无票"]
        }),
        expect.objectContaining({
          businessType: "expense_claim",
          businessId: "exp-reimb",
          businessTypeLabel: "员工报销",
          summaryTags: ["公司日常", "有发票（3张）", "交通费"]
        }),
        expect.objectContaining({
          businessType: "expense_claim",
          businessId: "exp-inc",
          businessTypeLabel: "无合同直付",
          summaryTags: ["含无票明细", "零星维修"]
        }),
        expect.objectContaining({
          businessType: "expense_claim",
          businessId: "exp-loan",
          businessTypeLabel: "暂支备用金",
          summaryTags: ["公司日常"]
        }),
        expect.objectContaining({
          businessType: "general_procurement",
          businessTypeLabel: "综合采购审批",
          summary: "总部文具补采 · 打印纸、订书机",
          summaryTags: ["办公用品", "公司日常"]
        }),
        expect.objectContaining({
          businessType: "temporary_contract_advance",
          summaryTags: ["待补合同暂付"]
        })
      ])
    );

    // O(1) batching guards: one batch read per child table regardless of document count
    expect(spotPaymentLineFindMany).toHaveBeenCalledTimes(1);
    expect(expenseClaimLineFindMany).toHaveBeenCalledTimes(1);
  });

  it("excludes legacy V1 company_transfer items from priority metadata while enabling V2 outgoing transfers and public-cash principal returns", async () => {
    const priorityFindMany = jest.fn().mockResolvedValue([
      {
        businessType: "company_transfer",
        businessId: "ct-v2",
        priority: "urgent",
        note: "今天转出",
        updatedAt: new Date("2026-12-29T06:00:00.000Z"),
        updatedBy: { name: "出纳甲" }
      }
    ]);
    const prisma = {
      paymentQueuePriority: { findMany: priorityFindMany },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-cd" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-cd", key: "comprehensive_director" }]) }
    };
    const service = new MeService(prisma as never, {} as never) as unknown as {
      attachPaymentQueuePriorities(
        userId: string,
        scopes: Array<{ projectId: string; roleKeys: string[] }>,
        items: WorkItem[]
      ): Promise<void>;
    };

    const items: WorkItem[] = [
      {
        id: "company_transfer:ct-v1:outgoing",
        type: "payment_execution",
        actionGroup: "payment",
        businessType: "company_transfer",
        businessId: "ct-v1",
        businessCode: "HZ-V1-001",
        title: "登记转出",
        projectName: "项目资金",
        amountText: "¥100.00",
        currentNode: "登记转出",
        stayedText: "",
        nextAction: "登记转出",
        targetPath: "/公司互转台账",
        tone: "warning"
      },
      {
        id: "company_transfer:ct-v1:incoming",
        type: "payment_execution",
        actionGroup: "payment",
        businessType: "company_transfer",
        businessId: "ct-v1",
        businessCode: "HZ-V1-001",
        title: "核验到账",
        projectName: "项目资金",
        amountText: "¥100.00",
        currentNode: "核验到账",
        stayedText: "",
        nextAction: "核验到账",
        targetPath: "/公司互转台账",
        tone: "warning"
      },
      {
        id: "company_transfer:ct-v2:registered_execution",
        type: "payment_execution",
        actionGroup: "payment",
        businessType: "company_transfer",
        businessId: "ct-v2",
        businessCode: "HZ-V2-001",
        title: "登记实际转账",
        projectName: "项目资金",
        amountText: "¥200.00",
        currentNode: "登记实际转账",
        stayedText: "",
        nextAction: "上传银行回单并登记实际转账",
        targetPath: "/公司互转台账?recordId=ct-v2",
        tone: "warning"
      },
      {
        id: "principal-return-pay:pr-cash-1",
        type: "payment_execution",
        actionGroup: "payment",
        businessType: "registered_principal_return",
        businessId: "pr-cash-1",
        businessCode: "垫资本金归还",
        title: "出资方 · 垫资本金归还",
        payerName: "公共现金",
        projectName: "公司日常",
        amountText: "待归还 ¥500.0000",
        currentNode: "登记实际归还",
        stayedText: "",
        nextAction: "登记实付",
        targetPath: "/垫资本金归还/pr-cash-1",
        tone: "warning"
      }
    ];

    await service.attachPaymentQueuePriorities("u-cd", [], items);

    // V1 items must NOT get priority metadata or editor
    expect(items[0]?.paymentPriorityBusinessType).toBeUndefined();
    expect(items[0]?.canSetPaymentPriority).toBeUndefined();
    expect(items[1]?.paymentPriorityBusinessType).toBeUndefined();
    expect(items[1]?.canSetPaymentPriority).toBeUndefined();

    // V2 company_transfer gets priority metadata, and comprehensive_director cannot edit company transfer
    expect(items[2]?.paymentPriorityBusinessType).toBe("company_transfer");
    expect(items[2]?.paymentPriority).toBe("urgent");
    expect(items[2]?.paymentPriorityNote).toBe("今天转出");
    expect(items[2]?.canSetPaymentPriority).toBe(false);

    // Public-cash principal return grants comprehensive_director canSetPaymentPriority=true
    expect(items[3]?.paymentPriorityBusinessType).toBe("registered_principal_return");
    expect(items[3]?.canSetPaymentPriority).toBe(true);
  });

  it("caches attachPaymentQueuePriorities inside readAuthorizedNotices so getWorkItemNotices cache hits do not re-query DB", async () => {
    const now = new Date("2026-12-29T08:00:00.000Z");
    const paymentQueuePriorityFindMany = jest.fn().mockResolvedValue([
      {
        businessType: "expense_claim",
        businessId: "ec-cached-1",
        priority: "urgent",
        note: "加急",
        updatedAt: now,
        updatedBy: { name: "出纳甲" }
      }
    ]);
    const basePrisma: Record<string, unknown> = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "u-cashier", name: "出纳甲", isActive: true }),
        findMany: jest.fn().mockResolvedValue([])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ projectId: null, positionId: "pos-fin" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-fin", key: "finance_staff" }])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", name: "项目一", isActive: true }]) },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ec-cached-1",
            projectId: "p-1",
            code: "BX-CACHE-1",
            claimType: "reimbursement",
            loanFundingChannel: null,
            paymentSubject: "company",
            paymentSubjectNameSnapshot: "建工主体",
            companyEntityNameSnapshot: "建工主体",
            status: "approved_pending_payment",
            reason: "差旅",
            applicantNameSnapshot: "张三",
            handledByNameSnapshot: "张三",
            payeeNameSnapshot: "张三",
            submittedAt: now,
            createdAt: now,
            requestedAmountCents: 10000n,
            companyPayableAmountCents: 10000n,
            fundedAmountCents: 0n,
            approvedAt: now,
            updatedAt: now
          }
        ])
      },
      paymentQueuePriority: { findMany: paymentQueuePriorityFindMany },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { findMany: jest.fn().mockResolvedValue([]) },
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementVersion: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([]) },
      temporaryContractAdvance: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    basePrisma.$transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(basePrisma);
    enableMeReadCacheForClient(basePrisma);

    try {
      const service = new MeService(basePrisma as never, {} as never);
      const first = await service.getWorkItemNotices("u-cashier", 0);
      expect(first.queues.pending[0]).toMatchObject({
        businessId: "ec-cached-1",
        paymentPriority: "urgent",
        paymentPriorityNote: "加急",
        canSetPaymentPriority: true
      });
      const callsAfterFirst = paymentQueuePriorityFindMany.mock.calls.length;
      expect(callsAfterFirst).toBe(1);

      const second = await service.getWorkItemNotices("u-cashier", 0);
      expect(second.queues.pending[0]?.paymentPriority).toBe("urgent");
      expect(paymentQueuePriorityFindMany.mock.calls.length).toBe(callsAfterFirst);

      // Invalidating cache forces fresh priority load
      invalidateMeReadCache({ client: basePrisma });
      await service.getWorkItemNotices("u-cashier", 0);
      expect(paymentQueuePriorityFindMany.mock.calls.length).toBe(callsAfterFirst + 1);
    } finally {
      invalidateMeReadCache({ client: basePrisma });
    }
  });

  it("routes V2 collaborative upload to company-level contract_staff and suppresses ghost review todo for non-handler director self-upload", async () => {
    const now = new Date("2026-12-29T08:00:00.000Z");
    const fingerprint = "a".repeat(64);
    const makePrisma = (pendingReview: { id: string; submittedByUserId: string; createdAt: Date } | null) => ({
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-v2",
            projectId: "p-1",
            code: "HT-V2-001",
            temporaryCode: null,
            name: "V2协作上传合同",
            ownerUserId: "handler-1",
            counterparty: "供货商甲",
            companyEntityName: "我方公司",
            voidedAt: null
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "v-v2",
            contractId: "c-v2",
            numericProtocolVersion: 2,
            status: "seal_approved_pending_archive",
            signingSubjectType: "our_company",
            documentContentRevision: 1,
            documentContentFingerprint: fingerprint,
            amountYuan: new Prisma.Decimal("120000.0000"),
            updatedAt: now
          }
        ])
      },
      contractSealTask: {
        findFirst: jest.fn().mockResolvedValue({
          id: "seal-1",
          contractVersionId: "v-v2",
          approvalInstanceId: "round-1",
          handlerUserId: "handler-1",
          status: "completed",
          completedAt: now,
          completedByUserId: "comp-dir-1"
        })
      },
      approvalInstance: {
        findUnique: jest.fn().mockResolvedValue({
          id: "round-1",
          status: "approved",
          businessType: "contract_version",
          flowType: "contract.approve",
          businessId: "v-v2",
          applicantUserId: "handler-1",
          frozenNodes: [
            {
              name: "项目经理",
              executionMode: "parallel",
              protocolVersion: 1,
              mode: "any",
              roleKeys: ["project_manager"],
              approvedRoleKeys: ["project_manager"],
              submissionSnapshot: {
                submissionProtocolVersion: 2,
                contractVersionId: "v-v2",
                documentContentRevision: 1,
                documentContentFingerprint: fingerprint,
                signingIdentity: { relationship: "inside" }
              }
            }
          ]
        })
      },
      contractV2ArchiveReview: {
        findFirst: jest.fn().mockResolvedValue(pendingReview)
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "handler-1", name: "原经办人" }])
      },
      position: {
        findUnique: jest.fn(async ({ where }: { where: { key: string } }) =>
          where.key === "contract_director"
            ? { id: "pos-dir" }
            : where.key === "contract_staff"
              ? { id: "pos-staff" }
              : null
        ),
        findMany: jest.fn().mockResolvedValue([])
      },
      userPosition: {
        findFirst: jest.fn(async ({ where }: { where: { userId: string; positionId: string } }) => {
          if (where.positionId === "pos-dir" && (where.userId === "director-1" || where.userId === "director-2")) {
            return { id: `up-${where.userId}` };
          }
          if (where.positionId === "pos-staff" && where.userId === "company-staff-1") {
            return { id: "up-company-staff-1" };
          }
          return null;
        }),
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findFirst: jest.fn().mockResolvedValue(null)
      }
    });

    type V2LifecycleCaller = {
      contractV2LifecycleWorkItems(
        userId: string,
        projectIds: string[],
        names: Map<string, string>
      ): Promise<{ pending: WorkItem[]; blocked: WorkItem[] }>;
    };

    // 1. Pending upload stage: company-level contract_staff sees collaborative upload todo (supplement)
    const uploadService = new MeService(makePrisma(null) as never, {} as never) as unknown as V2LifecycleCaller;
    const staffUpload = await uploadService.contractV2LifecycleWorkItems(
      "company-staff-1",
      ["p-1"],
      new Map([["p-1", "示范项目"]])
    );
    expect(staffUpload.pending).toEqual([
      expect.objectContaining({
        id: "contract-v2-archive:v-v2",
        actionGroup: "supplement",
        currentNode: "上传双方签章原件"
      })
    ]);

    // 2. Pending director confirm stage after non-handler director-1 uploaded:
    //    - director-1 MUST NOT receive a ghost review todo (cannot self-confirm own non-handler upload)
    //    - director-2 DOES receive the review todo
    const confirmPrisma = makePrisma({ id: "rev-1", submittedByUserId: "director-1", createdAt: now });
    const confirmService = new MeService(confirmPrisma as never, {} as never) as unknown as V2LifecycleCaller;
    const director1Result = await confirmService.contractV2LifecycleWorkItems(
      "director-1",
      ["p-1"],
      new Map([["p-1", "示范项目"]])
    );
    expect(director1Result.pending).toEqual([]);
    expect(director1Result.blocked).toEqual([]);

    const director2Result = await confirmService.contractV2LifecycleWorkItems(
      "director-2",
      ["p-1"],
      new Map([["p-1", "示范项目"]])
    );
    expect(director2Result.pending).toEqual([
      expect.objectContaining({
        id: "contract-v2-archive-confirm:v-v2",
        actionGroup: "review",
        currentNode: "待合同主管确认归档"
      })
    ]);
  });

  it("P0-3: countApprovalTodos, hasDelegatedApprovalTodo, and getFundsPendingBusinessIdsInTransaction reject revoked legacy frozen delegate assignments even when actor holds another active delegator", async () => {
    const evaluatedAt = new Date("2026-12-30T10:00:00.000Z");
    const past = new Date("2026-12-01T00:00:00.000Z");
    const future = new Date("2027-01-15T00:00:00.000Z");

    // Legacy frozen node without endsAt / delegationId whose DB ApprovalDelegation is revoked (enabled: false)
    const legacyRevokedNode = {
      name: "董事长/总经理",
      mode: "any",
      roleKeys: ["general_manager"],
      approvedRoleKeys: [],
      candidateUserIdsByRole: { general_manager: ["gm-1"] },
      assignments: [
        {
          kind: "delegate" as const,
          fromUserId: "gm-1",
          fromRoleKey: "general_manager",
          toUserId: "agent-1"
        }
      ]
    };
    const instance = {
      id: "inst-pay-legacy-revoked",
      businessType: "payment_request",
      businessId: "pay-legacy-revoked-1",
      flowType: "payment.approve",
      status: "in_progress",
      currentNodeIndex: 0,
      applicantUserId: "applicant-1",
      frozenNodes: [legacyRevokedNode],
      createdAt: past,
      updatedAt: past
    };

    const approvalDelegationFindMany = jest.fn(
      async (args?: { where?: { enabled?: boolean; OR?: unknown; toUserId?: string } }) => {
        // Active standing delegation from an UNRELATED delegator (other-pm) so delegatorIds.length > 0
        if (args?.where?.enabled === true) {
          return [{ fromUserId: "other-pm" }];
        }
        // Verification lookup for legacy (gm-1 -> agent-1) returns the revoked DB record
        return [
          {
            id: "del-legacy-revoked-1",
            fromUserId: "gm-1",
            toUserId: "agent-1",
            enabled: false,
            startsAt: past,
            endsAt: future,
            actionKey: "payment.approve",
            resourceType: "payment_request",
            resourceId: "pay-legacy-revoked-1"
          }
        ];
      }
    );

    const prisma = {
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([instance])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pay-legacy-revoked-1", projectId: "project-1" }
        ])
      },
      approvalDelegation: {
        findMany: approvalDelegationFindMany
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "agent-1", isActive: true },
          { id: "other-pm", isActive: true }
        ])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn().mockImplementation(async ({ where }: { where?: { userId?: string | { in?: string[] } } }) => {
          const ids =
            typeof where?.userId === "string"
              ? [where.userId]
              : Array.isArray(where?.userId?.in)
                ? where.userId.in
                : [];
          return ids.includes("other-pm")
            ? [{ userId: "other-pm", projectId: "project-1", positionKey: "project_manager" }]
            : [];
        })
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      registeredFundAccount: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const service = new MeService(prisma as never, {} as never) as unknown as {
      countApprovalTodos(
        scopes: Array<{ projectId: string; roleKeys: string[] }>,
        userId: string,
        evaluatedAt: Date
      ): Promise<{ contract: number; settlement: number; payment: number }>;
      hasDelegatedApprovalTodo(
        userId: string,
        projectId: string,
        node: unknown,
        evaluatedAt: Date
      ): Promise<boolean>;
      getFundsPendingBusinessIdsInTransaction: MeService["getFundsPendingBusinessIdsInTransaction"];
    };

    // 1. hasDelegatedApprovalTodo must return false even though agent-1 has another active delegator (other-pm)
    await expect(
      service.hasDelegatedApprovalTodo("agent-1", "project-1", legacyRevokedNode, evaluatedAt)
    ).resolves.toBe(false);

    // 2. countApprovalTodos sidebar badge count must be strictly 0 (no ghost payment badge)
    const counts = await service.countApprovalTodos(
      [{ projectId: "project-1", roleKeys: ["employee"] }],
      "agent-1",
      evaluatedAt
    );
    expect(counts.payment).toBe(0);

    // 3. getFundsPendingBusinessIdsInTransaction must also exclude pay-legacy-revoked-1
    const budget = { remaining: () => 200, consume: jest.fn() };
    const fundsPending = await service.getFundsPendingBusinessIdsInTransaction(
      prisma as never,
      "agent-1",
      ["project-1"],
      evaluatedAt,
      budget
    );
    expect(fundsPending.contractPaymentIds).toEqual([]);
  });

  it("P1-C: deducts PaymentExecutionRefund for reimbursement and incidental_expense in /me work items and funds workbench pending set", async () => {
    const now = new Date("2026-12-30T08:00:00.000Z");
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ id: "cashier-1", isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-cashier", projectId: null }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-cashier", key: "finance_staff" }]) },
      registeredFundAccount: { findUnique: jest.fn().mockResolvedValue(null) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ec-full-refund",
            projectId: "proj-1",
            code: "BX-REFUND-FULL",
            claimType: "reimbursement",
            status: "approved_pending_payment",
            loanFundingChannel: null,
            paymentSubject: "company",
            paymentSubjectNameSnapshot: "甲公司",
            companyEntityNameSnapshot: "甲公司",
            reason: "全额退款重开待付",
            applicantNameSnapshot: "张三",
            handledByNameSnapshot: "张三",
            payeeNameSnapshot: "张三",
            submittedAt: now,
            createdAt: now,
            requestedAmountCents: 100000n,
            companyPayableAmountCents: 100000n,
            fundedAmountCents: 100000n,
            approvedAt: now,
            updatedAt: now
          },
          {
            id: "ec-partial-refund",
            projectId: null,
            code: "LXFY-REFUND-PART",
            claimType: "incidental_expense",
            status: "partially_paid",
            loanFundingChannel: null,
            paymentSubject: "company",
            paymentSubjectNameSnapshot: "甲公司",
            companyEntityNameSnapshot: "甲公司",
            reason: "部分退款剩余待付",
            applicantNameSnapshot: "李四",
            handledByNameSnapshot: "李四",
            payeeNameSnapshot: "供应商乙",
            submittedAt: now,
            createdAt: now,
            requestedAmountCents: 80000n,
            companyPayableAmountCents: 80000n,
            fundedAmountCents: 60000n,
            approvedAt: now,
            updatedAt: now
          }
        ])
      },
      expenseClaimPaymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "exec-full", expenseClaimId: "ec-full-refund" },
          { id: "exec-part", expenseClaimId: "ec-partial-refund" }
        ])
      },
      paymentExecutionRefund: {
        findMany: jest.fn().mockResolvedValue([
          { expenseClaimPaymentExecutionId: "exec-full", amountCents: 100000n },
          { expenseClaimPaymentExecutionId: "exec-part", amountCents: 15000n }
        ])
      }
    };

    const service = new MeService(prisma as never, {} as never) as unknown as {
      getFundsPendingBusinessIdsInTransaction: MeService["getFundsPendingBusinessIdsInTransaction"];
      expenseFundingWorkItems(
        scopes: Array<{ projectId: string; roleKeys: string[] }>,
        names: ReadonlyMap<string, string>,
        userId: string
      ): Promise<Array<{ businessId: string; amountText: string }>>;
    };

    const budget = { remaining: () => 200, consume: jest.fn() };
    const fundsPending = await service.getFundsPendingBusinessIdsInTransaction(
      prisma as never,
      "cashier-1",
      ["proj-1"],
      now,
      budget
    );
    expect(fundsPending.expenseClaimIds).toEqual(["ec-full-refund", "ec-partial-refund"]);

    const items = await service.expenseFundingWorkItems(
      [{ projectId: "proj-1", roleKeys: ["finance_staff"] }],
      new Map([["proj-1", "示范项目"]]),
      "cashier-1"
    );
    expect(items).toEqual([
      expect.objectContaining({ businessId: "ec-full-refund", amountText: "¥1,000.00" }),
      expect.objectContaining({ businessId: "ec-partial-refund", amountText: "¥350.00" })
    ]);
  });
});
