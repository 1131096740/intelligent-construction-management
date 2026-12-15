import "reflect-metadata";
import { BadRequestException, ConflictException, ForbiddenException, ServiceUnavailableException } from "@nestjs/common";
import { createApiValidationPipe } from "../validation/api-validation";
import { FileService } from "../file/file.service";
import { CreateExpenseClaimDto } from "./dto/create-expense-claim.dto";
import { ExpenseClaimService } from "./expense-claim.service";

function createServiceHarness(options?: {
  actorActive?: boolean;
  files?: { assertFileHasNoBusinessBinding: jest.Mock } | null;
}) {
  const actorActive = options?.actorActive ?? true;
  let attachmentSeq = 0;
  const tx = {
    user: {
      findUnique: jest.fn().mockResolvedValue(
        actorActive ? { id: "user-a", name: "经办人", phone: "13800138000", isActive: true } : { id: "user-a", isActive: false }
      )
    },
    companyEntity: {
      findFirst: jest.fn().mockResolvedValue({ id: "company-1", name: "测试建筑公司" })
    },
    project: {
      findFirst: jest.fn().mockResolvedValue({ id: "project-1" })
    },
    projectParticipatingCompany: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([])
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue([])
    },
    position: {
      findMany: jest.fn().mockResolvedValue([])
    },
    projectMember: {
      findMany: jest.fn().mockResolvedValue([])
    },
    projectRosterMember: {
      findMany: jest.fn().mockResolvedValue([{ projectId: "project-1" }])
    },
    expenseClaim: {
      create: jest.fn().mockResolvedValue({
        id: "claim-1",
        code: "BX-20261215-001",
        status: "draft"
      })
    },
    expenseClaimLine: {
      createMany: jest.fn().mockResolvedValue({ count: 1 })
    },
    expenseClaimAttachment: {
      create: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
        id: `att-${++attachmentSeq}`,
        fileId: data.fileId,
        category: data.category,
        expenseCategory: data.expenseCategory ?? null,
        stage: data.stage,
        createdAt: new Date("2026-12-15T09:00:00Z")
      }))
    },
    $queryRaw: jest.fn().mockResolvedValue([])
  };
  const prisma = {
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
    user: tx.user,
    companyEntity: tx.companyEntity,
    project: tx.project,
    projectParticipatingCompany: tx.projectParticipatingCompany,
    userPosition: tx.userPosition,
    position: tx.position,
    projectMember: tx.projectMember,
    projectRosterMember: tx.projectRosterMember,
    expenseClaim: tx.expenseClaim,
    expenseClaimLine: tx.expenseClaimLine,
    expenseClaimAttachment: tx.expenseClaimAttachment
  };
  const numbering = { allocateDaily: jest.fn().mockResolvedValue("BX-20261215-001") };
  const audit = { record: jest.fn().mockResolvedValue({}) };
  const visibility = {
    businessProjectIdsInTransaction: jest.fn().mockResolvedValue(["project-1"]),
    visibleProjectIds: jest.fn().mockResolvedValue(["project-1"]),
    visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(["project-1"])
  };
  const files =
    options?.files === null
      ? undefined
      : (options?.files ?? {
          assertFileHasNoBusinessBinding: jest.fn().mockImplementation(async (_tx: unknown, fileId: string) => ({
            id: fileId,
            uploadedByUserId: "user-a",
            storageStatus: "active"
          }))
        });

  const service = new ExpenseClaimService(
    prisma as never,
    numbering as never,
    audit as never,
    undefined,
    visibility as never,
    files as never
  );

  return { service, tx, prisma, audit, files };
}

function validReimbursementInput(overrides: Partial<CreateExpenseClaimDto> = {}): CreateExpenseClaimDto {
  return {
    claimType: "reimbursement",
    paymentSubjectKind: "company",
    companyEntityId: "company-1",
    projectId: "project-1",
    applicantUserId: "user-a",
    reason: "差旅及办公用品报销",
    requestedAmountYuan: "120.00",
    lines: [
      {
        expenseCategory: "差旅费",
        occurredOn: "2026-12-15",
        purpose: "高铁票",
        receiptCount: 1,
        amountYuan: "120.00",
        evidenceType: "invoice"
      }
    ],
    ...overrides
  };
}

describe("ExpenseClaim pre-create upload and atomic attachment binding", () => {
  it("validates CreateExpenseClaimDto.attachments with optional category, expenseCategory, and note", async () => {
    const pipe = createApiValidationPipe();
    const valid = (await pipe.transform(
      validReimbursementInput({
        attachments: [
          { fileId: "file-1" },
          { fileId: "file-2", category: "receipt_or_other", expenseCategory: "交通费", note: "电子行程单" }
        ]
      }),
      { type: "body", metatype: CreateExpenseClaimDto }
    )) as CreateExpenseClaimDto;

    expect(valid.attachments).toHaveLength(2);
    expect(valid.attachments?.[0]?.fileId).toBe("file-1");
    expect(valid.attachments?.[1]?.category).toBe("receipt_or_other");

    await expect(
      pipe.transform(
        validReimbursementInput({
          attachments: [{ fileId: "file-1", category: "invalid_category" as never }]
        }),
        { type: "body", metatype: CreateExpenseClaimDto }
      )
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform(
        validReimbursementInput({
          attachments: [{ fileId: "   " }]
        }),
        { type: "body", metatype: CreateExpenseClaimDto }
      )
    ).rejects.toThrow(BadRequestException);
  });

  it("assertCanUploadPreCreateDraftAttachment allows active users and rejects inactive users", async () => {
    const active = createServiceHarness({ actorActive: true });
    await expect(active.service.assertCanUploadPreCreateDraftAttachment("user-a")).resolves.toBeUndefined();

    const inactive = createServiceHarness({ actorActive: false });
    await expect(inactive.service.assertCanUploadPreCreateDraftAttachment("user-a")).rejects.toThrow(ForbiddenException);
  });

  it("atomically binds deduplicated attachments on create() with default invoice category and audit records", async () => {
    const { service, tx, audit, files } = createServiceHarness();

    const created = await service.create(
      "user-a",
      validReimbursementInput({
        attachments: [
          { fileId: "file-1" },
          { fileId: "file-1", category: "other" },
          { fileId: "file-2", category: "receipt_or_other", expenseCategory: "差旅费", note: "纸质收据拍照" }
        ]
      })
    );

    expect(created.id).toBe("claim-1");
    expect(files!.assertFileHasNoBusinessBinding).toHaveBeenCalledTimes(2);
    expect(files!.assertFileHasNoBusinessBinding).toHaveBeenNthCalledWith(1, tx, "file-1");
    expect(files!.assertFileHasNoBusinessBinding).toHaveBeenNthCalledWith(2, tx, "file-2");

    expect(tx.expenseClaimAttachment.create).toHaveBeenCalledTimes(2);
    expect(tx.expenseClaimAttachment.create).toHaveBeenNthCalledWith(1, {
      data: {
        expenseClaimId: "claim-1",
        fileId: "file-1",
        category: "invoice",
        expenseCategory: null,
        stage: "draft",
        attachedByUserId: "user-a"
      }
    });
    expect(tx.expenseClaimAttachment.create).toHaveBeenNthCalledWith(2, {
      data: {
        expenseClaimId: "claim-1",
        fileId: "file-2",
        category: "receipt_or_other",
        expenseCategory: "差旅费",
        stage: "draft",
        attachedByUserId: "user-a"
      }
    });

    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        actorUserId: "user-a",
        action: "expense_claim.attachment.attach",
        businessType: "expense_claim",
        businessId: "claim-1",
        metadata: expect.objectContaining({
          fileId: "file-1",
          category: "invoice",
          attachedOnCreate: true
        })
      })
    );
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        actorUserId: "user-a",
        action: "expense_claim.attachment.attach",
        businessType: "expense_claim",
        businessId: "claim-1",
        metadata: expect.objectContaining({
          fileId: "file-2",
          category: "receipt_or_other",
          expenseCategory: "差旅费",
          note: "纸质收据拍照",
          attachedOnCreate: true
        })
      })
    );
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "expense_claim.draft.create",
        metadata: expect.objectContaining({ attachmentCount: 2 })
      })
    );
  });

  it("rejects create() when an attachment was uploaded by another user", async () => {
    const { service, tx } = createServiceHarness({
      files: {
        assertFileHasNoBusinessBinding: jest.fn().mockResolvedValue({
          id: "file-foreign",
          uploadedByUserId: "user-other",
          storageStatus: "active"
        })
      }
    });

    await expect(
      service.create(
        "user-a",
        validReimbursementInput({
          attachments: [{ fileId: "file-foreign", category: "invoice" }]
        })
      )
    ).rejects.toThrow(ForbiddenException);
    expect(tx.expenseClaimAttachment.create).not.toHaveBeenCalled();
  });

  it("rejects create() when an attachment already has a conflicting business binding", async () => {
    const { service, tx } = createServiceHarness({
      files: {
        assertFileHasNoBusinessBinding: jest.fn().mockRejectedValue(
          new ConflictException("该文件已绑定其他业务记录，请重新上传文件")
        )
      }
    });

    await expect(
      service.create(
        "user-a",
        validReimbursementInput({
          attachments: [{ fileId: "file-bound", category: "invoice" }]
        })
      )
    ).rejects.toThrow(ConflictException);
    expect(tx.expenseClaimAttachment.create).not.toHaveBeenCalled();
  });

  it("rejects create() with ServiceUnavailableException when attachments are supplied without FileService", async () => {
    const { service } = createServiceHarness({ files: null });

    await expect(
      service.create(
        "user-a",
        validReimbursementInput({
          attachments: [{ fileId: "file-1", category: "invoice" }]
        })
      )
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it("allows uploader to preview unbound pre-uploaded file and UserFormDraftAttachment before POST /expense-claims, while blocking other users", async () => {
    const emptyFindFirst = jest.fn().mockResolvedValue(null);
    const emptyFindUnique = jest.fn().mockResolvedValue(null);
    const emptyFindMany = jest.fn().mockResolvedValue([]);
    const userFormDraftAttachmentFindFirst = jest.fn().mockResolvedValue(null);
    const defaultModel = {
      findFirst: emptyFindFirst,
      findUnique: emptyFindUnique,
      findMany: emptyFindMany,
      groupBy: emptyFindMany,
      count: jest.fn().mockResolvedValue(0)
    };
    const mockTx = new Proxy(
      {
        userFormDraftAttachment: { findFirst: userFormDraftAttachmentFindFirst },
        $queryRaw: jest.fn().mockImplementation(async (query: { strings?: readonly string[] } | string) => {
          const sql = typeof query === "string" ? query : (query?.strings?.join(" ") ?? "");
          if (sql.includes("to_regclass")) {
            return [{ state: "absent", signedContractFileBindings: "absent" }];
          }
          return [];
        })
      } as Record<string, unknown>,
      {
        get(target, prop: string) {
          if (prop in target) return target[prop];
          return defaultModel;
        }
      }
    );

    const fileService = new FileService(
      { $transaction: jest.fn((fn: (c: typeof mockTx) => unknown) => fn(mockTx)) } as never,
      { bucketName: jest.fn().mockReturnValue("private-bucket") } as never,
      { record: jest.fn() } as never
    );

    const assertAccess = (
      fileService as unknown as {
        assertCanDownloadFileObject(
          tx: typeof mockTx,
          file: { id: string; objectKey: string; uploadedByUserId: string; mimeType: string; storageStatus: string },
          actorUserId: string
        ): Promise<unknown>;
      }
    ).assertCanDownloadFileObject.bind(fileService);

    const file = {
      id: "pre-upload-file-1",
      objectKey: "uploads/pre-upload-file-1-invoice.jpg",
      uploadedByUserId: "user-a",
      mimeType: "image/jpeg",
      storageStatus: "active"
    };

    // 1) Unbound pre-uploaded file: uploader allowed, other user blocked
    await expect(assertAccess(mockTx, file, "user-a")).resolves.toBeUndefined();
    await expect(assertAccess(mockTx, file, "user-other")).rejects.toThrow(ForbiddenException);

    // 2) Saved in UserFormDraftAttachment: draft owner (same as uploader) allowed, other user blocked
    userFormDraftAttachmentFindFirst.mockResolvedValueOnce({
      id: "draft-att-1",
      draft: { ownerUserId: "user-a" }
    });
    await expect(assertAccess(mockTx, file, "user-a")).resolves.toBeUndefined();

    userFormDraftAttachmentFindFirst.mockResolvedValueOnce({
      id: "draft-att-1",
      draft: { ownerUserId: "user-a" }
    });
    await expect(assertAccess(mockTx, file, "user-other")).rejects.toThrow(ForbiddenException);
  });
});
