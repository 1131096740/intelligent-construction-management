import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { hasAnyBusinessFileBinding } from "../file/file-business-binding";
import { invalidateMeReadCache } from "../me/me-read-cache";
import {
  CreateUserFormDraftDto,
  ListUserFormDraftsQueryDto,
  UpdateUserFormDraftDto,
  UserFormDraftAttachmentInputDto
} from "./dto/user-form-draft.dto";
import { sanitizeUserFormDraftPayload } from "./user-form-draft-sanitizer";
import {
  USER_FORM_DRAFT_FORM_META,
  USER_FORM_DRAFT_MAX_ATTACHMENTS,
  USER_FORM_DRAFT_MAX_PER_USER,
  USER_FORM_DRAFT_REVISION_CONFLICT_CODE,
  USER_FORM_DRAFT_REVISION_CONFLICT_MESSAGE,
  USER_FORM_DRAFT_SLOT_KEY_PATTERN,
  isSupportedUserFormDraftFormKey,
  type UserFormDraftFormKey
} from "./user-form-draft.constants";

export interface UserFormDraftSummary {
  id: string;
  formKey: UserFormDraftFormKey;
  schemaVersion: number;
  revision: number;
  title: string;
  amountText: string | null;
  projectId: string | null;
  scopeKey: string | null;
  attachmentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface UserFormDraftAttachmentDetail {
  id: string;
  slotKey: string;
  fileId: string;
  originalName: string;
  sizeBytes: number;
  mimeType: string;
  createdAt: string;
}

export interface UserFormDraftDetail extends UserFormDraftSummary {
  payload: Record<string, unknown>;
  attachments: UserFormDraftAttachmentDetail[];
}

interface NormalizedAttachmentInput {
  slotKey: string;
  fileId: string;
}

interface DraftDetailRow {
  id: string;
  ownerUserId: string;
  formKey: string;
  schemaVersion: number;
  revision: number;
  title: string;
  amountText: string | null;
  projectId: string | null;
  scopeKey: string | null;
  payload: Prisma.JsonValue;
  createdAt: Date;
  updatedAt: Date;
  attachments: Array<{
    id: string;
    slotKey: string;
    fileId: string;
    createdAt: Date;
    file: {
      originalName: string;
      sizeBytes: number;
      mimeType: string;
    };
  }>;
}

function normalizeOptionalText(
  value: string | null | undefined
): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeTitle(
  rawTitle: string,
  formKey: UserFormDraftFormKey
): string {
  const trimmed = rawTitle.trim();
  if (trimmed.length > 0) {
    return trimmed;
  }
  return USER_FORM_DRAFT_FORM_META[formKey].label;
}

function normalizeAttachmentInputs(
  attachments: readonly UserFormDraftAttachmentInputDto[] | undefined
): NormalizedAttachmentInput[] | undefined {
  if (attachments === undefined) return undefined;
  if (attachments.length > USER_FORM_DRAFT_MAX_ATTACHMENTS) {
    throw new BadRequestException(
      `单条草稿最多关联 ${USER_FORM_DRAFT_MAX_ATTACHMENTS} 个附件`
    );
  }
  const seen = new Set<string>();
  const normalized: NormalizedAttachmentInput[] = [];
  for (const item of attachments) {
    const slotKey = typeof item?.slotKey === "string" ? item.slotKey.trim() : "";
    const fileId = typeof item?.fileId === "string" ? item.fileId.trim() : "";
    if (!USER_FORM_DRAFT_SLOT_KEY_PATTERN.test(slotKey)) {
      throw new BadRequestException("附件槽位标识格式不正确");
    }
    if (!fileId) {
      throw new BadRequestException("附件文件标识不能为空");
    }
    const dedupeKey = `${slotKey}\u0000${fileId}`;
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);
    normalized.push({ slotKey, fileId });
  }
  return normalized;
}

function toPayloadObject(value: Prisma.JsonValue): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function toDraftDetail(row: DraftDetailRow): UserFormDraftDetail {
  return {
    id: row.id,
    formKey: row.formKey as UserFormDraftFormKey,
    schemaVersion: row.schemaVersion,
    revision: row.revision,
    title: row.title,
    amountText: row.amountText,
    projectId: row.projectId,
    scopeKey: row.scopeKey,
    attachmentCount: row.attachments.length,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    payload: toPayloadObject(row.payload),
    attachments: row.attachments.map((attachment) => ({
      id: attachment.id,
      slotKey: attachment.slotKey,
      fileId: attachment.fileId,
      originalName: attachment.file.originalName,
      sizeBytes: attachment.file.sizeBytes,
      mimeType: attachment.file.mimeType,
      createdAt: attachment.createdAt.toISOString()
    }))
  };
}

@Injectable()
export class UserFormDraftService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    actorUserId: string,
    query: ListUserFormDraftsQueryDto = {}
  ): Promise<{
    items: UserFormDraftSummary[];
    availableActions: Array<"create_draft" | "update_draft" | "delete_draft">;
  }> {
    const formKey = query.formKey?.trim() || undefined;
    if (formKey && !isSupportedUserFormDraftFormKey(formKey)) {
      throw new BadRequestException("不支持的草稿表单类型");
    }
    const scopeKey = query.scopeKey?.trim() || undefined;

    const rows = await this.prisma.userFormDraft.findMany({
      where: {
        ownerUserId: actorUserId,
        ...(formKey ? { formKey } : {}),
        ...(scopeKey ? { scopeKey } : {})
      },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        formKey: true,
        schemaVersion: true,
        revision: true,
        title: true,
        amountText: true,
        projectId: true,
        scopeKey: true,
        createdAt: true,
        updatedAt: true,
        _count: {
          select: {
            attachments: true
          }
        }
      }
    });

    return {
      items: rows.map((row) => ({
        id: row.id,
        formKey: row.formKey as UserFormDraftFormKey,
        schemaVersion: row.schemaVersion,
        revision: row.revision,
        title: row.title,
        amountText: row.amountText,
        projectId: row.projectId,
        scopeKey: row.scopeKey,
        attachmentCount: row._count.attachments,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString()
      })),
      availableActions: ["create_draft", "update_draft", "delete_draft"]
    };
  }

  async getById(
    actorUserId: string,
    draftId: string
  ): Promise<UserFormDraftDetail> {
    const id = draftId.trim();
    if (!id) {
      throw new NotFoundException("草稿不存在或已被删除");
    }
    const detail = await this.loadDraftDetail(this.prisma, id, actorUserId);
    if (!detail) {
      throw new NotFoundException("草稿不存在或已被删除");
    }
    return detail;
  }

  async create(
    actorUserId: string,
    dto: CreateUserFormDraftDto
  ): Promise<UserFormDraftDetail> {
    if (!isSupportedUserFormDraftFormKey(dto.formKey)) {
      throw new BadRequestException("不支持的草稿表单类型");
    }
    const sanitizedPayload = sanitizeUserFormDraftPayload(dto.payload);
    const attachments = normalizeAttachmentInputs(dto.attachments) ?? [];
    const title = normalizeTitle(dto.title, dto.formKey);
    const schemaVersion = dto.schemaVersion ?? 1;
    const amountText = normalizeOptionalText(dto.amountText) ?? null;
    const projectId = normalizeOptionalText(dto.projectId) ?? null;
    const scopeKey = normalizeOptionalText(dto.scopeKey) ?? null;

    const detail = await this.prisma.$transaction(async (tx) => {
      const existingCount = await tx.userFormDraft.count({
        where: { ownerUserId: actorUserId }
      });
      if (existingCount >= USER_FORM_DRAFT_MAX_PER_USER) {
        throw new BadRequestException(
          `个人草稿箱已达上限（${USER_FORM_DRAFT_MAX_PER_USER} 条），请先清理旧草稿后再保存`
        );
      }

      await this.assertDraftAttachmentsAllowed(tx, actorUserId, attachments);

      const created = await tx.userFormDraft.create({
        data: {
          ownerUserId: actorUserId,
          formKey: dto.formKey,
          schemaVersion,
          revision: 1,
          title,
          amountText,
          projectId,
          scopeKey,
          payload: sanitizedPayload as Prisma.InputJsonValue,
          ...(attachments.length > 0
            ? {
                attachments: {
                  create: attachments.map((item) => ({
                    slotKey: item.slotKey,
                    fileId: item.fileId
                  }))
                }
              }
            : {})
        },
        select: { id: true }
      });

      const loaded = await this.loadDraftDetail(tx, created.id, actorUserId);
      if (!loaded) {
        throw new NotFoundException("草稿不存在或已被删除");
      }
      return loaded;
    });

    invalidateMeReadCache({ client: this.prisma, userId: actorUserId });
    return detail;
  }

  async update(
    actorUserId: string,
    draftId: string,
    dto: UpdateUserFormDraftDto
  ): Promise<UserFormDraftDetail> {
    const id = draftId.trim();
    if (!id) {
      throw new NotFoundException("草稿不存在或已被删除");
    }
    const sanitizedPayload =
      dto.payload !== undefined
        ? sanitizeUserFormDraftPayload(dto.payload)
        : undefined;
    const attachments = normalizeAttachmentInputs(dto.attachments);

    const detail = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.userFormDraft.findFirst({
        where: { id, ownerUserId: actorUserId },
        select: { id: true, formKey: true, revision: true }
      });
      if (!existing) {
        throw new NotFoundException("草稿不存在或已被删除");
      }

      if (attachments !== undefined) {
        await this.assertDraftAttachmentsAllowed(tx, actorUserId, attachments);
      }

      const updateData: Prisma.UserFormDraftUpdateManyMutationInput = {
        revision: { increment: 1 },
        updatedAt: new Date()
      };
      if (dto.schemaVersion !== undefined) {
        updateData.schemaVersion = dto.schemaVersion;
      }
      if (dto.title !== undefined) {
        const formKey = isSupportedUserFormDraftFormKey(existing.formKey)
          ? existing.formKey
          : "fund_cash_return";
        updateData.title = normalizeTitle(dto.title, formKey);
      }
      if (dto.amountText !== undefined) {
        updateData.amountText = normalizeOptionalText(dto.amountText) ?? null;
      }
      if (dto.projectId !== undefined) {
        updateData.projectId = normalizeOptionalText(dto.projectId) ?? null;
      }
      if (dto.scopeKey !== undefined) {
        updateData.scopeKey = normalizeOptionalText(dto.scopeKey) ?? null;
      }
      if (sanitizedPayload !== undefined) {
        updateData.payload = sanitizedPayload as Prisma.InputJsonValue;
      }

      const updated = await tx.userFormDraft.updateMany({
        where: {
          id,
          ownerUserId: actorUserId,
          revision: dto.expectedRevision
        },
        data: updateData
      });

      if (updated.count === 0) {
        const latestDraft = await this.loadDraftDetail(tx, id, actorUserId);
        if (!latestDraft) {
          throw new NotFoundException("草稿不存在或已被删除");
        }
        throw new ConflictException({
          statusCode: 409,
          code: USER_FORM_DRAFT_REVISION_CONFLICT_CODE,
          message: USER_FORM_DRAFT_REVISION_CONFLICT_MESSAGE,
          latestDraft
        });
      }

      if (attachments !== undefined) {
        await tx.userFormDraftAttachment.deleteMany({
          where: { draftId: id }
        });
        if (attachments.length > 0) {
          await tx.userFormDraftAttachment.createMany({
            data: attachments.map((item) => ({
              draftId: id,
              slotKey: item.slotKey,
              fileId: item.fileId
            }))
          });
        }
      }

      const loaded = await this.loadDraftDetail(tx, id, actorUserId);
      if (!loaded) {
        throw new NotFoundException("草稿不存在或已被删除");
      }
      return loaded;
    });

    invalidateMeReadCache({ client: this.prisma, userId: actorUserId });
    return detail;
  }

  async remove(
    actorUserId: string,
    draftId: string
  ): Promise<{ deleted: boolean; id: string }> {
    const id = draftId.trim();
    if (!id) {
      return { deleted: false, id: draftId };
    }
    const result = await this.prisma.userFormDraft.deleteMany({
      where: {
        id,
        ownerUserId: actorUserId
      }
    });
    if (result.count > 0) {
      invalidateMeReadCache({ client: this.prisma, userId: actorUserId });
    }
    return {
      deleted: result.count > 0,
      id
    };
  }

  private async assertDraftAttachmentsAllowed(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    attachments: readonly NormalizedAttachmentInput[]
  ): Promise<void> {
    const uniqueFileIds = [...new Set(attachments.map((item) => item.fileId))];
    if (uniqueFileIds.length === 0) {
      return;
    }

    const files = await tx.fileObject.findMany({
      where: { id: { in: uniqueFileIds } },
      select: {
        id: true,
        uploadedByUserId: true,
        storageStatus: true
      }
    });
    const fileById = new Map(files.map((file) => [file.id, file]));

    for (const fileId of uniqueFileIds) {
      const file = fileById.get(fileId);
      if (!file || file.storageStatus !== "active") {
        throw new BadRequestException("草稿附件不存在或当前不可用，请重新上传");
      }
      if (file.uploadedByUserId !== actorUserId) {
        throw new ForbiddenException("草稿附件必须由当前用户本人上传");
      }
    }

    if (await hasAnyBusinessFileBinding(tx, uniqueFileIds)) {
      throw new BadRequestException("部分附件已绑定正式业务单据，不能关联到草稿");
    }
  }

  private async loadDraftDetail(
    client: PrismaService | Prisma.TransactionClient,
    draftId: string,
    ownerUserId: string
  ): Promise<UserFormDraftDetail | null> {
    const row = await client.userFormDraft.findFirst({
      where: {
        id: draftId,
        ownerUserId
      },
      include: {
        attachments: {
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          include: {
            file: {
              select: {
                originalName: true,
                sizeBytes: true,
                mimeType: true
              }
            }
          }
        }
      }
    });
    if (!row) {
      return null;
    }
    return toDraftDetail(row);
  }
}
