import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { FileService } from "./file.service";
import { signedSettlementUploadPrefix } from "./signed-settlement-file";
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

  it("propagates DB errors from company role lookup instead of masking them as 403", async () => {
    const tx = makeBaseTx({
      offlinePaidBackfillRecord: {
        findFirst: jest.fn().mockResolvedValue({ id: "bl-1" })
      }
    });
    const service = makeService(tx);
    jest
      .spyOn((service as unknown as { companyRoles: { resolveActiveRoleScopesInTransaction: () => Promise<string[]> } }).companyRoles, "resolveActiveRoleScopesInTransaction")
      .mockRejectedValue(new Error("db connection lost"));

    await expect(
      service.assertCanDownloadFile(tx as never, "file-1", "chairman-1")
    ).rejects.toThrow("db connection lost");
  });

  it("throws ForbiddenException for denied spot files and ConflictException for cross-business conflicts", async () => {
    const tx = makeBaseTx();
    const service = makeService(tx);
    jest
      .spyOn((service as unknown as { spotAccess: { resolveFileDownloadAccess: () => Promise<string> } }).spotAccess, "resolveFileDownloadAccess")
      .mockResolvedValue("denied");

    await expect(
      service.assertCanDownloadFile(tx as never, "file-1", "user-1")
    ).rejects.toBeInstanceOf(ForbiddenException);

    const txConflict = makeBaseTx({
      contractTakeoverCorrection: {
        groupBy: jest.fn().mockResolvedValue([{ projectId: "p-1" }, { projectId: "p-2" }])
      }
    });
    const serviceConflict = makeService(txConflict);
    await expect(
      serviceConflict.assertCanDownloadFile(txConflict as never, "file-1", "user-1")
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("aligns signed settlement, upstream/affiliate settlement, owner contract, contract archive, and project expense file ACL to 10 roles with project_manager isolation", async () => {
    const mkRoleTx = (projectId: string, role: string, extra: Record<string, unknown> = {}) =>
      makeBaseTx({
        userPosition: {
          findMany: jest.fn(async ({ where }: { where: { projectId: string | null | { in?: string[] } } }) => {
            if (where.projectId === null) return [];
            if (typeof where.projectId === "string") {
              return where.projectId === projectId ? [{ positionId: `pos-${role}`, projectId }] : [];
            }
            if (where.projectId?.in) {
              return where.projectId.in.includes(projectId) ? [{ positionId: `pos-${role}`, projectId }] : [];
            }
            return [];
          })
        },
        position: {
          findMany: jest.fn().mockResolvedValue([{ id: `pos-${role}`, key: role }])
        },
        projectMember: {
          findMany: jest.fn(async ({ where }: { where: { projectId?: string | { in?: string[] } } }) => {
            if (typeof where?.projectId === "string") {
              return where.projectId === projectId ? [{ projectId, positionKey: role }] : [];
            }
            const allowedIds = where?.projectId?.in;
            if (allowedIds && !allowedIds.includes(projectId)) return [];
            return [{ projectId, positionKey: role }];
          })
        },
        project: {
          findMany: jest.fn().mockResolvedValue([{ id: projectId, name: projectId }])
        },
        ...extra
      });

    // 1) Signed contract settlement attachment: 10 roles + project_manager scope
    const signedFile = {
      id: "file-signed",
      bucket: "private-local",
      objectKey: `${signedSettlementUploadPrefix("proj-1")}doc.pdf`,
      originalName: "已签结算.pdf",
      mimeType: "application/pdf",
      sizeBytes: 128,
      uploadedByUserId: "other-uploader",
      storageStatus: "active",
      contentSha256: "abc"
    };
    const signedExtra = {
      fileObject: { findUnique: jest.fn().mockResolvedValue(signedFile), findMany: jest.fn().mockResolvedValue([]) },
      signedContractSettlementAttachment: {
        findUnique: jest.fn().mockResolvedValue({
          sha256: "abc",
          settlement: { projectId: "proj-1", ownerUserId: "owner-1", state: "confirmed" }
        })
      }
    };
    for (const role of ["chairman", "finance_director", "comprehensive_staff", "project_manager"]) {
      const tx = mkRoleTx("proj-1", role, signedExtra);
      await expect(makeService(tx).assertCanDownloadFile(tx as never, "file-signed", `u-${role}`)).resolves.toMatchObject({ id: "file-signed" });
    }
    const txOtherPm = mkRoleTx("proj-2", "project_manager", signedExtra);
    await expect(makeService(txOtherPm).assertCanDownloadFile(txOtherPm as never, "file-signed", "pm-other")).rejects.toBeInstanceOf(ForbiddenException);
    const txEmp = mkRoleTx("proj-1", "employee", signedExtra);
    await expect(makeService(txEmp).assertCanDownloadFile(txEmp as never, "file-signed", "emp-1")).rejects.toBeInstanceOf(ForbiddenException);

    // 2) Project expense attachment: finance_accountant, finance_staff, material_staff, comprehensive_staff allowed
    const expenseExtra = {
      projectExpenseRequest: {
        findFirst: jest.fn().mockResolvedValue({ projectId: "proj-1", applicantUserId: "applicant-1" })
      }
    };
    for (const role of ["finance_accountant", "finance_staff", "material_staff", "comprehensive_staff"]) {
      const tx = mkRoleTx("proj-1", role, expenseExtra);
      await expect(makeService(tx).assertCanDownloadFile(tx as never, "file-1", `u-${role}`)).resolves.toMatchObject({ id: "file-1" });
    }
    const txExpenseEmp = mkRoleTx("proj-1", "employee", expenseExtra);
    await expect(makeService(txExpenseEmp).assertCanDownloadFile(txExpenseEmp as never, "file-1", "emp-1")).rejects.toBeInstanceOf(ForbiddenException);

    // 3) Upstream settlement & affiliate settlement vouchers: comprehensive_staff, finance_director, budget_director allowed
    const upstreamExtra = {
      projectUpstreamSettlement: {
        findFirst: jest.fn().mockResolvedValue({ projectId: "proj-1" })
      }
    };
    for (const role of ["comprehensive_staff", "finance_director", "budget_director", "budget_staff", "project_manager"]) {
      const tx = mkRoleTx("proj-1", role, upstreamExtra);
      await expect(makeService(tx).assertCanDownloadFile(tx as never, "file-1", `u-${role}`)).resolves.toMatchObject({ id: "file-1" });
    }
    const txUpstreamEmp = mkRoleTx("proj-1", "employee", upstreamExtra);
    await expect(makeService(txUpstreamEmp).assertCanDownloadFile(txUpstreamEmp as never, "file-1", "emp-1")).rejects.toBeInstanceOf(ForbiddenException);

    const affiliateSettlementExtra = {
      $queryRaw: jest.fn().mockImplementation(async (query: { sql?: string; strings?: readonly string[] }) => {
        const sql = typeof query?.sql === "string"
          ? query.sql
          : Array.isArray(query?.strings)
            ? query.strings.join("?")
            : "";
        if (sql.includes("ProjectAffiliateSettlementFact")) {
          return [{ projectId: "proj-1" }];
        }
        if (sql.includes("to_regclass") || sql.includes("state")) {
          return [{ state: "absent" }];
        }
        return [];
      })
    };
    for (const role of ["budget_director", "budget_staff", "comprehensive_staff", "finance_director", "project_manager"]) {
      const tx = mkRoleTx("proj-1", role, affiliateSettlementExtra);
      await expect(makeService(tx).assertCanDownloadFile(tx as never, "file-1", `u-${role}`)).resolves.toMatchObject({ id: "file-1" });
    }

    // 4) Owner contract attachment: comprehensive_director, comprehensive_staff, project_manager scoped
    const ownerExtra = {
      projectOwnerContract: {
        findFirst: jest.fn().mockImplementation(async ({ where }: { where?: { voidedAt?: unknown } }) =>
          where?.voidedAt === null ? { projectId: "proj-1" } : null
        )
      }
    };
    for (const role of ["comprehensive_director", "comprehensive_staff", "project_manager"]) {
      const tx = mkRoleTx("proj-1", role, ownerExtra);
      await expect(makeService(tx).assertCanDownloadFile(tx as never, "file-1", `u-${role}`)).resolves.toMatchObject({ id: "file-1" });
    }
    const txOwnerOtherPm = mkRoleTx("proj-2", "project_manager", ownerExtra);
    await expect(makeService(txOwnerOtherPm).assertCanDownloadFile(txOwnerOtherPm as never, "file-1", "pm-2")).rejects.toBeInstanceOf(ForbiddenException);

    // 5) Contract archive file: comprehensive_staff allowed
    const contractArchiveExtra = {
      contractArchiveFile: {
        findFirst: jest.fn().mockResolvedValue({
          id: "caf-1",
          contractVersionId: "cv-1",
          fileId: "file-1",
          status: "confirmed"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ id: "cv-1", contractId: "c-1" })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({ id: "c-1", projectId: "proj-1" })
      }
    };
    const txCompStaff = mkRoleTx("proj-1", "comprehensive_staff", contractArchiveExtra);
    await expect(makeService(txCompStaff).assertCanDownloadFile(txCompStaff as never, "file-1", "cs-1")).resolves.toMatchObject({ id: "file-1" });
  });
});
