import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { FileService } from "./file.service";
import { yuanToExactCentsBigInt } from "../contract-takeover/contract-simple-takeover.service";

function makeBaseTx(overrides: Record<string, unknown> = {}) {
  const base: Record<string, unknown> = {
    $queryRaw: jest.fn().mockImplementation(async (query: { sql?: string; strings?: readonly string[] }) => {
      const sql = typeof query?.sql === "string"
        ? query.sql
        : Array.isArray(query?.strings)
          ? query.strings.join("?")
          : "";
      if (sql.includes("to_regclass") || sql.includes("state")) {
        return [{ state: "absent" }];
      }
      return [];
    }),
    user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, mustChangePassword: false }) },
    userPosition: { findMany: jest.fn().mockResolvedValue([]) },
    projectMember: { findMany: jest.fn().mockResolvedValue([]) },
    position: { findMany: jest.fn().mockResolvedValue([]) },
    fileObject: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue({
        id: "file-1",
        bucket: "private-local",
        objectKey: "uploads/file-1.pdf",
        originalName: "敏感凭证.pdf",
        mimeType: "application/pdf",
        sizeBytes: 128,
        uploadedByUserId: "former-uploader",
        storageStatus: "active"
      })
    },
    auditLog: { create: jest.fn() },
    ...overrides
  };
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && !(prop in target) && prop !== "then") {
        target[prop] = {
          findFirst: jest.fn().mockResolvedValue(null),
          findUnique: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([]),
          groupBy: jest.fn().mockResolvedValue([]),
          count: jest.fn().mockResolvedValue(0)
        };
      }
      return Reflect.get(target, prop, receiver);
    }
  });
}

function makeService(tx: Record<string, unknown>) {
  const prisma = {
    $transaction: jest.fn(async (cb: (client: unknown) => unknown) => cb(tx))
  };
  const audit = { record: jest.fn() };
  const storage = { bucketName: jest.fn().mockReturnValue("private-local"), read: jest.fn() };
  return new FileService(prisma as never, audit as never, storage as never);
}

describe("issue #514 private file ACL hardening & exact takeover decimal conversion", () => {
  it("blocks former uploader who lost project access from downloading a bound payment voucher", async () => {
    const tx = makeBaseTx({
      paymentExecution: {
        findFirst: jest.fn().mockResolvedValue({
          id: "exec-1",
          paymentRequestId: "pay-1",
          voucherFileId: "file-1"
        })
      },
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({ id: "pay-1", projectId: "proj-1" })
      }
    });
    const service = makeService(tx);

    await expect(
      service.assertCanDownloadFile(tx as never, "file-1", "former-uploader")
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("blocks former uploader from downloading an unconfirmed settlement archive file", async () => {
    const tx = makeBaseTx({
      settlementArchiveFile: {
        findFirst: jest.fn().mockResolvedValue({
          id: "saf-1",
          settlementId: "set-1",
          fileId: "file-1",
          status: "pending_confirm"
        })
      }
    });
    const service = makeService(tx);

    await expect(
      service.assertCanDownloadFile(tx as never, "file-1", "former-uploader")
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("blocks former uploader from downloading a voided project proxy payment voucher", async () => {
    const tx = makeBaseTx({
      projectProxyPayment: {
        findFirst: jest.fn().mockImplementation(async ({ where }: { where?: { voidedAt?: unknown } }) => {
          if (where?.voidedAt === null) return null;
          return { projectId: "proj-1" };
        })
      }
    });
    const service = makeService(tx);

    await expect(
      service.assertCanDownloadFile(tx as never, "file-1", "former-uploader")
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("allows uploader to read a genuinely unlinked temporary upload", async () => {
    const tx = makeBaseTx();
    const service = makeService(tx);

    await expect(
      service.assertCanDownloadFile(tx as never, "file-1", "former-uploader")
    ).resolves.toMatchObject({ id: "file-1" });
  });

  it("enforces sensitiveBusinessReadAllowed on ArchiveRecord for settlement and payment_request", async () => {
    const txSettlement = makeBaseTx({
      fileObject: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "结算归档.pdf",
          mimeType: "application/pdf",
          sizeBytes: 128,
          uploadedByUserId: "system-1",
          storageStatus: "active"
        })
      },
      archiveRecord: {
        findFirst: jest.fn().mockResolvedValue({
          businessType: "settlement",
          businessId: "set-1"
        })
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "set-1",
          projectId: "proj-1",
          preparedByUserId: "other-staff"
        })
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "employee" }])
      }
    });
    const service1 = makeService(txSettlement);
    // Unrelated ordinary employee must not bypass sensitiveBusinessReadAllowed via ArchiveRecord
    await expect(
      service1.assertCanDownloadFile(txSettlement as never, "file-1", "unrelated-employee")
    ).rejects.toBeInstanceOf(ForbiddenException);

    const txSettlementSuperAdmin = makeBaseTx({
      fileObject: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "结算归档.pdf",
          mimeType: "application/pdf",
          sizeBytes: 128,
          uploadedByUserId: "system-1",
          storageStatus: "active"
        })
      },
      archiveRecord: {
        findFirst: jest.fn().mockResolvedValue({
          businessType: "settlement",
          businessId: "set-1"
        })
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "set-1",
          projectId: "proj-1",
          preparedByUserId: "other-staff"
        })
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "pos-sa" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-sa", key: "super_admin" }])
      }
    });
    const service1Sa = makeService(txSettlementSuperAdmin);
    await expect(
      service1Sa.assertCanDownloadFile(txSettlementSuperAdmin as never, "file-1", "super-admin-1")
    ).rejects.toBeInstanceOf(ForbiddenException);

    const txPayment = makeBaseTx({
      fileObject: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "付款归档.pdf",
          mimeType: "application/pdf",
          sizeBytes: 128,
          uploadedByUserId: "system-1",
          storageStatus: "active"
        })
      },
      archiveRecord: {
        findFirst: jest.fn().mockResolvedValue({
          businessType: "payment_request",
          businessId: "pay-1"
        })
      },
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pay-1",
          projectId: "proj-1"
        })
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "employee" }])
      }
    });
    const service2 = makeService(txPayment);
    // Unrelated ordinary employee must not bypass sensitiveBusinessReadAllowed on payment ArchiveRecord
    await expect(
      service2.assertCanDownloadFile(txPayment as never, "file-1", "unrelated-employee")
    ).rejects.toBeInstanceOf(ForbiddenException);

    const txPaymentSuperAdmin = makeBaseTx({
      fileObject: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "付款归档.pdf",
          mimeType: "application/pdf",
          sizeBytes: 128,
          uploadedByUserId: "system-1",
          storageStatus: "active"
        })
      },
      archiveRecord: {
        findFirst: jest.fn().mockResolvedValue({
          businessType: "payment_request",
          businessId: "pay-1"
        })
      },
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pay-1",
          projectId: "proj-1"
        })
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "pos-sa" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-sa", key: "super_admin" }])
      }
    });
    const service2Sa = makeService(txPaymentSuperAdmin);
    await expect(
      service2Sa.assertCanDownloadFile(txPaymentSuperAdmin as never, "file-1", "super-admin-1")
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("converts yuan strings and floats to exact BigInt cents without IEEE-754 drift", () => {
    expect(yuanToExactCentsBigInt("90071992547409.93")).toBe(9007199254740993n);
    expect(yuanToExactCentsBigInt(19.99)).toBe(1999n);
    expect(yuanToExactCentsBigInt("1.005")).toBe(101n);
    expect(yuanToExactCentsBigInt(null)).toBe(0n);
  });
});
