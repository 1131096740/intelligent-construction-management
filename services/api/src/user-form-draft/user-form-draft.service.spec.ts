import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException
} from "@nestjs/common";
import * as fileBindings from "../file/file-business-binding";
import {
  enableMeReadCacheForClient,
  getMeCachedEntry,
  setMeCachedEntry
} from "../me/me-read-cache";
import { sanitizeUserFormDraftPayload } from "./user-form-draft-sanitizer";
import {
  USER_FORM_DRAFT_FORM_KEYS,
  USER_FORM_DRAFT_FORM_META,
  USER_FORM_DRAFT_MAX_PER_USER,
  USER_FORM_DRAFT_REVISION_CONFLICT_CODE,
  USER_FORM_DRAFT_REVISION_CONFLICT_MESSAGE,
  getUserFormDraftFormMeta,
  isSupportedUserFormDraftFormKey
} from "./user-form-draft.constants";
import { UserFormDraftService } from "./user-form-draft.service";

interface StoredDraft {
  id: string;
  ownerUserId: string;
  formKey: string;
  schemaVersion: number;
  revision: number;
  title: string;
  amountText: string | null;
  projectId: string | null;
  scopeKey: string | null;
  payload: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

interface StoredAttachment {
  id: string;
  draftId: string;
  slotKey: string;
  fileId: string;
  createdAt: Date;
}

interface StoredFile {
  id: string;
  uploadedByUserId: string;
  storageStatus: string;
  originalName: string;
  sizeBytes: number;
  mimeType: string;
}

function createInMemoryDraftPrisma(initialFiles: StoredFile[] = []) {
  const drafts = new Map<string, StoredDraft>();
  const attachments: StoredAttachment[] = [];
  const files = new Map(initialFiles.map((file) => [file.id, file]));
  let seq = 0;

  const hydrate = (draft: StoredDraft) => ({
    ...draft,
    attachments: attachments
      .filter((item) => item.draftId === draft.id)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
      .map((item) => {
        const file = files.get(item.fileId)!;
        return {
          ...item,
          file: {
            originalName: file.originalName,
            sizeBytes: file.sizeBytes,
            mimeType: file.mimeType
          }
        };
      })
  });

  const txClient = {
    userFormDraft: {
      findMany: jest.fn(async ({ where }: { where: { ownerUserId: string; formKey?: string; scopeKey?: string } }) =>
        [...drafts.values()]
          .filter(
            (draft) =>
              draft.ownerUserId === where.ownerUserId &&
              (!where.formKey || draft.formKey === where.formKey) &&
              (!where.scopeKey || draft.scopeKey === where.scopeKey)
          )
          .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.id.localeCompare(a.id))
          .map((draft) => ({
            ...draft,
            _count: {
              attachments: attachments.filter((item) => item.draftId === draft.id).length
            }
          }))
      ),
      findFirst: jest.fn(async ({ where }: { where: { id: string; ownerUserId: string } }) => {
        const draft = drafts.get(where.id);
        if (!draft || draft.ownerUserId !== where.ownerUserId) return null;
        return hydrate(draft);
      }),
      count: jest.fn(async ({ where }: { where: { ownerUserId: string } }) =>
        [...drafts.values()].filter((draft) => draft.ownerUserId === where.ownerUserId).length
      ),
      create: jest.fn(
        async ({
          data
        }: {
          data: Omit<StoredDraft, "id" | "createdAt" | "updatedAt"> & {
            attachments?: { create: Array<{ slotKey: string; fileId: string }> };
          };
        }) => {
          seq += 1;
          const now = new Date(Date.UTC(2026, 11, 11, 10, 0, seq));
          const id = `draft-${seq}`;
          const row: StoredDraft = {
            id,
            ownerUserId: data.ownerUserId,
            formKey: data.formKey,
            schemaVersion: data.schemaVersion,
            revision: data.revision,
            title: data.title,
            amountText: data.amountText,
            projectId: data.projectId,
            scopeKey: data.scopeKey,
            payload: data.payload,
            createdAt: now,
            updatedAt: now
          };
          drafts.set(id, row);
          for (const item of data.attachments?.create ?? []) {
            seq += 1;
            attachments.push({
              id: `att-${seq}`,
              draftId: id,
              slotKey: item.slotKey,
              fileId: item.fileId,
              createdAt: now
            });
          }
          return { id };
        }
      ),
      updateMany: jest.fn(
        async ({
          where,
          data
        }: {
          where: { id: string; ownerUserId: string; revision: number };
          data: Partial<StoredDraft> & { revision?: { increment: number } };
        }) => {
          const draft = drafts.get(where.id);
          if (!draft || draft.ownerUserId !== where.ownerUserId || draft.revision !== where.revision) {
            return { count: 0 };
          }
          const next: StoredDraft = {
            ...draft,
            ...(data.schemaVersion !== undefined ? { schemaVersion: data.schemaVersion } : {}),
            ...(data.title !== undefined ? { title: data.title } : {}),
            ...(data.amountText !== undefined ? { amountText: data.amountText } : {}),
            ...(data.projectId !== undefined ? { projectId: data.projectId } : {}),
            ...(data.scopeKey !== undefined ? { scopeKey: data.scopeKey } : {}),
            ...(data.payload !== undefined ? { payload: data.payload } : {}),
            revision: draft.revision + (data.revision?.increment ?? 0),
            updatedAt: data.updatedAt ?? new Date()
          };
          drafts.set(draft.id, next);
          return { count: 1 };
        }
      ),
      deleteMany: jest.fn(async ({ where }: { where: { id: string; ownerUserId: string } }) => {
        const draft = drafts.get(where.id);
        if (!draft || draft.ownerUserId !== where.ownerUserId) {
          return { count: 0 };
        }
        drafts.delete(where.id);
        for (let idx = attachments.length - 1; idx >= 0; idx -= 1) {
          if (attachments[idx]?.draftId === where.id) {
            attachments.splice(idx, 1);
          }
        }
        return { count: 1 };
      })
    },
    userFormDraftAttachment: {
      deleteMany: jest.fn(async ({ where }: { where: { draftId: string } }) => {
        let count = 0;
        for (let idx = attachments.length - 1; idx >= 0; idx -= 1) {
          if (attachments[idx]?.draftId === where.draftId) {
            attachments.splice(idx, 1);
            count += 1;
          }
        }
        return { count };
      }),
      createMany: jest.fn(async ({ data }: { data: Array<{ draftId: string; slotKey: string; fileId: string }> }) => {
        for (const item of data) {
          seq += 1;
          attachments.push({
            id: `att-${seq}`,
            draftId: item.draftId,
            slotKey: item.slotKey,
            fileId: item.fileId,
            createdAt: new Date(Date.UTC(2026, 11, 11, 10, 5, seq))
          });
        }
        return { count: data.length };
      })
    },
    fileObject: {
      findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.map((id) => files.get(id)).filter((file): file is StoredFile => Boolean(file))
      )
    }
  };

  const client = {
    ...txClient,
    $transaction: jest.fn(async <T>(fn: (tx: typeof txClient) => Promise<T>): Promise<T> => fn(txClient)),
    __store: { drafts, attachments, files }
  };

  return client;
}

describe("UserFormDraftService", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("deeply strips password fields from nested payloads and arrays", () => {
    const sanitized = sanitizeUserFormDraftPayload({
      amountYuan: "50000.00",
      password: "secret-1",
      confirmationPassword: "secret-2",
      currentPassword: "secret-3",
      confirmPassword: "secret-4",
      PASSWD: "secret-5",
      nested: {
        keep: "ok",
        adminPassword: "secret-6",
        login_pwd: "secret-7",
        userPwd: "secret-8"
      },
      rows: [
        { memo: "row-1", operatorPassword: "secret-9" },
        { memo: "row-2", pwd: "secret-10" }
      ]
    });

    expect(sanitized).toEqual({
      amountYuan: "50000.00",
      nested: { keep: "ok" },
      rows: [{ memo: "row-1" }, { memo: "row-2" }]
    });
  });

  it("creates, lists, reads, updates with optimistic locking, and idempotently deletes own drafts", async () => {
    const bindingSpy = jest
      .spyOn(fileBindings, "hasAnyBusinessFileBinding")
      .mockResolvedValue(false);
    const prisma = createInMemoryDraftPrisma([
      {
        id: "file-1",
        uploadedByUserId: "user-1",
        storageStatus: "active",
        originalName: "回单.pdf",
        sizeBytes: 12345,
        mimeType: "application/pdf"
      }
    ]);
    enableMeReadCacheForClient(prisma);
    setMeCachedEntry(prisma, "workItems", "user-1", { cached: true });

    const service = new UserFormDraftService(prisma as never);
    const created = await service.create("user-1", {
      formKey: "fund_cash_return",
      title: "  项目A · 项目现金回流  ",
      amountText: "¥50,000.00",
      projectId: "project-a",
      scopeKey: "account-1",
      payload: {
        amountYuan: "50000.00",
        confirmationPassword: "must-never-be-saved",
        nested: { currentPassword: "nope", note: "半成品备注" }
      },
      attachments: [
        { slotKey: "evidence", fileId: "file-1" },
        { slotKey: "evidence", fileId: "file-1" }
      ]
    });

    expect(created).toMatchObject({
      formKey: "fund_cash_return",
      schemaVersion: 1,
      revision: 1,
      title: "项目A · 项目现金回流",
      amountText: "¥50,000.00",
      projectId: "project-a",
      scopeKey: "account-1",
      attachmentCount: 1,
      payload: {
        amountYuan: "50000.00",
        nested: { note: "半成品备注" }
      },
      attachments: [
        {
          slotKey: "evidence",
          fileId: "file-1",
          originalName: "回单.pdf",
          sizeBytes: 12345,
          mimeType: "application/pdf"
        }
      ]
    });
    expect(bindingSpy).toHaveBeenCalledWith(expect.anything(), ["file-1"]);
    expect(getMeCachedEntry(prisma, "workItems", "user-1")).toBeUndefined();

    // Another user cannot read or delete this draft
    await expect(service.getById("user-2", created.id)).rejects.toBeInstanceOf(
      NotFoundException
    );
    await expect(service.remove("user-2", created.id)).resolves.toEqual({
      deleted: false,
      id: created.id
    });

    // Listing filters by owner, formKey, and scopeKey
    const listed = await service.list("user-1", {
      formKey: "fund_cash_return",
      scopeKey: "account-1"
    });
    expect(listed.items).toHaveLength(1);
    expect(listed.availableActions).toEqual([
      "create_draft",
      "update_draft",
      "delete_draft"
    ]);
    expect(listed.items[0]).toMatchObject({
      id: created.id,
      attachmentCount: 1,
      revision: 1
    });
    expect((await service.list("user-2")).items).toEqual([]);

    // Update increments revision and strips passwords again
    setMeCachedEntry(prisma, "workItems", "user-1", { cached: true });
    const updated = await service.update("user-1", created.id, {
      expectedRevision: 1,
      title: "项目A · 更新后",
      payload: { amountYuan: "60000.00", password: "strip-me" }
    });
    expect(updated.revision).toBe(2);
    expect(updated.title).toBe("项目A · 更新后");
    expect(updated.payload).toEqual({ amountYuan: "60000.00" });
    expect(updated.attachments).toHaveLength(1);
    expect(getMeCachedEntry(prisma, "workItems", "user-1")).toBeUndefined();

    // Stale expectedRevision yields 409 Conflict with latestDraft
    try {
      await service.update("user-1", created.id, {
        expectedRevision: 1,
        title: "stale overwrite"
      });
      throw new Error("Expected ConflictException");
    } catch (error) {
      expect(error).toBeInstanceOf(ConflictException);
      const response = (error as ConflictException).getResponse() as Record<
        string,
        unknown
      >;
      expect(response).toMatchObject({
        statusCode: 409,
        code: USER_FORM_DRAFT_REVISION_CONFLICT_CODE,
        message: USER_FORM_DRAFT_REVISION_CONFLICT_MESSAGE,
        latestDraft: expect.objectContaining({
          id: created.id,
          revision: 2,
          title: "项目A · 更新后"
        })
      });
    }

    // Idempotent delete
    setMeCachedEntry(prisma, "workItems", "user-1", { cached: true });
    await expect(service.remove("user-1", created.id)).resolves.toEqual({
      deleted: true,
      id: created.id
    });
    expect(getMeCachedEntry(prisma, "workItems", "user-1")).toBeUndefined();
    await expect(service.remove("user-1", created.id)).resolves.toEqual({
      deleted: false,
      id: created.id
    });
  });

  it("enforces attachment ownership, active status, and non-formal-binding checks", async () => {
    const prisma = createInMemoryDraftPrisma([
      {
        id: "file-other-user",
        uploadedByUserId: "user-2",
        storageStatus: "active",
        originalName: "other.pdf",
        sizeBytes: 100,
        mimeType: "application/pdf"
      },
      {
        id: "file-deleted",
        uploadedByUserId: "user-1",
        storageStatus: "deleted",
        originalName: "gone.pdf",
        sizeBytes: 100,
        mimeType: "application/pdf"
      },
      {
        id: "file-bound-formal",
        uploadedByUserId: "user-1",
        storageStatus: "active",
        originalName: "formal.pdf",
        sizeBytes: 100,
        mimeType: "application/pdf"
      }
    ]);
    const service = new UserFormDraftService(prisma as never);

    await expect(
      service.create("user-1", {
        formKey: "fund_advance",
        title: "测试",
        payload: {},
        attachments: [{ slotKey: "evidence", fileId: "file-other-user" }]
      })
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expect(
      service.create("user-1", {
        formKey: "fund_advance",
        title: "测试",
        payload: {},
        attachments: [{ slotKey: "evidence", fileId: "file-deleted" }]
      })
    ).rejects.toBeInstanceOf(BadRequestException);

    jest.spyOn(fileBindings, "hasAnyBusinessFileBinding").mockResolvedValue(true);
    await expect(
      service.create("user-1", {
        formKey: "fund_advance",
        title: "测试",
        payload: {},
        attachments: [{ slotKey: "evidence", fileId: "file-bound-formal" }]
      })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("enforces the per-user maximum of 100 drafts and falls back blank titles to form label", async () => {
    const prisma = createInMemoryDraftPrisma();
    const service = new UserFormDraftService(prisma as never);

    const blankTitleDraft = await service.create("user-1", {
      formKey: "non_operating_income",
      title: "   ",
      payload: {}
    });
    expect(blankTitleDraft.title).toBe("营业外收入草稿");

    prisma.userFormDraft.count.mockResolvedValueOnce(USER_FORM_DRAFT_MAX_PER_USER);
    await expect(
      service.create("user-1", {
        formKey: "payment_request",
        title: "第101条",
        payload: {}
      })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("supports all 15 whitelisted formKeys across create, read, update, target path, and delete", async () => {
    expect(USER_FORM_DRAFT_FORM_KEYS).toHaveLength(15);
    const expectedWave3Routes: Record<string, string> = {
      company_pool_receipt: "/资金账户/统筹资金入账/新建?draftId=d-test",
      principal_repayment_backfill: "/资金账户/已归还本金补录/新建?draftId=d-test",
      bank_fee: "/资金账户/银行扣费/新建?draftId=d-test",
      contract_legacy_debt_offset: "/合同管理/老项目旧欠抵扣/新建?draftId=d-test",
      outbound_loan: "/借款总台账/对外出借/新建?draftId=d-test",
      outbound_loan_repayment: "/借款总台账/收回本金/新建?draftId=d-test",
      outbound_loan_backfill: "/借款总台账/补录已出借/新建?draftId=d-test",
      loan_bilateral_offset: "/借款总台账/双向互抵/新建?draftId=d-test"
    };

    const prisma = createInMemoryDraftPrisma();
    const service = new UserFormDraftService(prisma as never);

    for (const formKey of USER_FORM_DRAFT_FORM_KEYS) {
      expect(isSupportedUserFormDraftFormKey(formKey)).toBe(true);
      const meta = getUserFormDraftFormMeta(formKey);
      expect(meta).not.toBeNull();
      expect(meta?.label).toBe(USER_FORM_DRAFT_FORM_META[formKey].label);
      if (expectedWave3Routes[formKey]) {
        expect(meta?.buildTargetPath("d-test")).toBe(expectedWave3Routes[formKey]);
      }

      const created = await service.create("user-wave3", {
        formKey,
        title: "",
        payload: { sampleField: formKey, confirmationPassword: "never-persist" }
      });
      expect(created.formKey).toBe(formKey);
      expect(created.title).toBe(USER_FORM_DRAFT_FORM_META[formKey].label);
      expect(created.payload).toEqual({ sampleField: formKey });

      const restored = await service.getById("user-wave3", created.id);
      expect(restored.payload).toEqual({ sampleField: formKey });

      const deleted = await service.remove("user-wave3", created.id);
      expect(deleted).toEqual({ deleted: true, id: created.id });
    }

    expect(isSupportedUserFormDraftFormKey("unsupported_form_key")).toBe(false);
    expect(getUserFormDraftFormMeta("unsupported_form_key")).toBeNull();
  });
});
