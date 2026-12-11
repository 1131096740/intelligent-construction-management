import { ForbiddenException } from "@nestjs/common";
import type { FileObject, Prisma } from "@prisma/client";
import { FileService } from "./file.service";

function makeFile(overrides: Partial<FileObject> = {}): FileObject {
  return {
    id: "file-draft-1",
    bucket: "private",
    objectKey: "uploads/2026/12/file-draft-1.pdf",
    originalName: "凭证.pdf",
    mimeType: "application/pdf",
    sizeBytes: 1024,
    uploadedByUserId: "user-owner",
    contentSha256: "a".repeat(64),
    storageStatus: "active",
    purgeReceiptId: null,
    supersedesFileObjectId: null,
    createdAt: new Date("2026-12-11T00:00:00.000Z"),
    ...overrides
  };
}

function makeTx(options: {
  draftOwnerUserId?: string | null;
  cashReturnBound?: boolean;
}) {
  const defaultDelegate = {
    findFirst: jest.fn().mockResolvedValue(null),
    findUnique: jest.fn().mockResolvedValue(null),
    findMany: jest.fn().mockResolvedValue([]),
    groupBy: jest.fn().mockResolvedValue([]),
    count: jest.fn().mockResolvedValue(0)
  };
  const overrides: Record<string, unknown> = {
    $queryRaw: jest.fn(async (sql: Prisma.Sql) => {
      if (sql?.text?.includes("registered_payment_voucher_catalog")) {
        return [{ state: "absent", signedContractFileBindings: "absent" }];
      }
      return [];
    }),
    projectCashReturnRegistration: {
      findUnique: jest.fn().mockResolvedValue(
        options.cashReturnBound ? { id: "cash-return-1" } : null
      )
    },
    userFormDraftAttachment: {
      findFirst: jest.fn().mockResolvedValue(
        options.draftOwnerUserId
          ? {
              id: "draft-att-1",
              draft: { ownerUserId: options.draftOwnerUserId }
            }
          : null
      )
    }
  };
  return new Proxy(overrides, {
    get(target, prop) {
      if (typeof prop === "string" && prop in target) {
        return target[prop];
      }
      return defaultDelegate;
    }
  }) as unknown as Prisma.TransactionClient;
}

describe("FileService UserFormDraftAttachment download authorization", () => {
  function createService(roles: string[] = []) {
    const service = new FileService({} as never, {} as never);
    (
      service as unknown as {
        companyRoles: {
          resolveActiveRoleScopesInTransaction: jest.Mock;
        };
      }
    ).companyRoles = {
      resolveActiveRoleScopesInTransaction: jest.fn().mockResolvedValue(roles)
    };
    return service;
  }

  async function runAccessCheck(
    service: FileService,
    tx: Prisma.TransactionClient,
    file: FileObject,
    actorUserId: string
  ) {
    return (
      service as unknown as {
        assertCanDownloadFileObject(
          tx: Prisma.TransactionClient,
          file: FileObject,
          actorUserId: string
        ): Promise<unknown>;
      }
    ).assertCanDownloadFileObject(tx, file, actorUserId);
  }

  it("allows download/preview when actor is both draft owner and file uploader", async () => {
    const service = createService();
    const tx = makeTx({ draftOwnerUserId: "user-owner" });
    await expect(
      runAccessCheck(service, tx, makeFile({ uploadedByUserId: "user-owner" }), "user-owner")
    ).resolves.toBeUndefined();
  });

  it("denies download/preview for another user even when the file is attached to a draft", async () => {
    const service = createService();
    const tx = makeTx({ draftOwnerUserId: "user-owner" });
    await expect(
      runAccessCheck(service, tx, makeFile({ uploadedByUserId: "user-owner" }), "user-other")
    ).rejects.toThrow(ForbiddenException);
  });

  it("denies download/preview when draft owner does not match file uploader", async () => {
    const service = createService();
    const tx = makeTx({ draftOwnerUserId: "user-owner" });
    await expect(
      runAccessCheck(
        service,
        tx,
        makeFile({ uploadedByUserId: "someone-else" }),
        "user-owner"
      )
    ).rejects.toThrow(ForbiddenException);
  });

  it("hands authorization over to the formal business table once formally submitted", async () => {
    const service = createService(["finance_director"]);
    const tx = makeTx({ draftOwnerUserId: "user-owner", cashReturnBound: true });
    await expect(
      runAccessCheck(
        service,
        tx,
        makeFile({ uploadedByUserId: "user-owner" }),
        "finance-director-user"
      )
    ).resolves.toBeUndefined();
  });
});
