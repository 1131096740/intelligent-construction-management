import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  SETTLEMENT_IN_PROGRESS_STATUSES,
  type DetailActionReadModel
} from "@jiangkong/shared-domain";
import { PrismaService } from "../database/prisma.service";
import { withSerializableRetry } from "../database/serializable-transaction";
import type { AbandonSettlementDraftDto } from "./dto/abandon-settlement-draft.dto";
import { AuditService } from "../audit/audit.service";
import {
  settlementContractTypeBlockReason
} from "./contract-settlement-capacity";
import { ContractSettlementProcessService } from "./contract-settlement-process.service";
import {
  settlementBasicEntryDefinition,
  settlementBasicEntryValues
} from "./settlement-business-entry-definition";
import { settlementLineEntryDefinition, settlementLineEntryValues } from "./settlement-line-business-entry-definition";
import {
  isSettlementDraftSerializationConflict,
  loadSettlementDraftLifecycle,
  loadSettlementDraftLifecycles,
  lockSettlementDraftMutationBoundary,
  type SettlementDraftLifecycleClassification
} from "./settlement-draft-lifecycle";

@Injectable()
export class SettlementDraftService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(),
    @Optional() private readonly processes?: ContractSettlementProcessService
  ) {}

  async list(projectId: string, actorUserId: string) {
    const drafts = await this.prisma.settlementDraft.findMany({
      where: { projectId, ownerUserId: actorUserId, status: { not: "abandoned" } },
      orderBy: { updatedAt: "desc" }
    });
    const contracts = drafts.length ? await this.prisma.contract.findMany({
      where: { id: { in: [...new Set(drafts.map((draft) => draft.contractId))] } },
      select: { id: true, contractTypeKey: true }
    }) : [];
    const typeByContract = new Map(contracts.map((contract) => [contract.id, contract.contractTypeKey]));
    const lifecycles = await loadSettlementDraftLifecycles(this.prisma, drafts);
    return drafts.flatMap((draft) => {
      const lifecycle = lifecycles.get(draft.id)!;
      return lifecycle.lifecycleKind === "formal_record"
        ? []
        : [this.readModel(
            draft,
            settlementContractTypeBlockReason(typeByContract.get(draft.contractId)),
            lifecycle
          )];
    });
  }

  async get(projectId: string, draftId: string, actorUserId: string) {
    const draft = await this.prisma.settlementDraft.findUnique({
      where: { id: draftId }
    });
    this.assertOwnedDraft(draft, projectId, actorUserId);
    const contract = await this.prisma.contract.findUnique({
      where: { id: draft!.contractId },
      select: { contractTypeKey: true }
    });
    const [documents, lifecycle] = await Promise.all([
      this.draftDocuments(draftId),
      loadSettlementDraftLifecycle(this.prisma, draft!)
    ]);
    const draftLines = await this.prisma.settlementDraftLine.findMany({
      where: { settlementDraftId: draftId, status: "active" }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
    });
    return {
      ...this.readModel(
        draft!,
        settlementContractTypeBlockReason(contract?.contractTypeKey),
        lifecycle
      ),
      documents,
      businessEntry: {
        definition: settlementBasicEntryDefinition(draft!),
        values: settlementBasicEntryValues(draft!)
      },
      businessEntryLines: draftLines.map((line) => ({
        lineKey: line.lineKey,
        definition: settlementLineEntryDefinition(line),
        values: settlementLineEntryValues(line)
      }))
    };
  }

  async finalPreparation(projectId: string, draftId: string, actorUserId: string) {
    const draft = await this.prisma.settlementDraft.findUnique({ where: { id: draftId } });
    this.assertOwnedDraft(draft, projectId, actorUserId);
    if (!draft!.isFinal) {
      return { isFinal: false, checks: [] };
    }
    const [contract, previousSettlements, otherDraftCount, inProgressSettlementCount] = await Promise.all([
      this.prisma.contract.findUnique({ where: { id: draft!.contractId } }),
      this.prisma.settlement.findMany({
        where: {
          contractId: draft!.contractId,
          status: { in: ["effective", "partially_paid", "paid"] }
        },
        select: { amountCents: true }
      }),
      this.prisma.settlementDraft.count({
        where: { contractId: draft!.contractId, id: { not: draftId }, status: "draft" }
      }),
      this.prisma.settlement.count({
        where: { contractId: draft!.contractId, status: { in: [...SETTLEMENT_IN_PROGRESS_STATUSES] } }
      })
    ]);
    const declaration = draft!.finalDeclarationSnapshot as { accepted?: unknown } | null;
    const checks = [
      {
        key: "final_declaration",
        label: "最终结算总体声明",
        status: declaration?.accepted === true ? "ready" : "action_required",
        message: declaration?.accepted === true
          ? "已确认：生效后不再发起新结算，未实施余量不再结算。"
          : "请确认最终结算总体声明。"
      },
      {
        key: "prior_effective_history",
        label: "历史已生效结算",
        status: "ready",
        amountCents: previousSettlements.reduce((total, item) => total + item.amountCents, 0n).toString(),
        message: `已纳入 ${previousSettlements.length} 笔历史生效结算。`
      },
      {
        key: "unresolved_settlements",
        label: "未完成结算",
        status: otherDraftCount + inProgressSettlementCount === 0 ? "ready" : "blocking",
        message: otherDraftCount + inProgressSettlementCount === 0
          ? "不存在其他未完成的结算草稿或审批中结算。"
          : `仍有 ${otherDraftCount + inProgressSettlementCount} 笔未完成结算，暂不能提交最终结算。`
      },
      {
        key: "settlement_entry",
        label: "合同结算入口",
        status: contract?.settlementClosedAt || contract?.finalSettlementId ? "blocking" : "ready",
        message: contract?.settlementClosedAt || contract?.finalSettlementId
          ? "合同已经由最终结算关闭。"
          : "最终归档生效后将自动关闭新的结算入口。"
      }
    ];
    return { isFinal: true, checks };
  }

  async abandon(
    projectId: string,
    draftId: string,
    actorUserId: string,
    input: AbandonSettlementDraftDto
  ) {
    const reason = input.reason?.trim() ?? "";
    if (input.action === "abandon_application" && !reason) {
      throw new BadRequestException("放弃结算申请必须填写原因");
    }
    try {
      return await withSerializableRetry(this.prisma, async (tx) => {
        const boundary = await lockSettlementDraftMutationBoundary(tx, draftId);
        if (!boundary) {
          throw new NotFoundException("未找到结算草稿，请刷新后重试");
        }
        const { draft, lifecycle } = boundary;
        this.assertOwnedDraft(draft, projectId, actorUserId);

        if (draft.status === "abandoned") {
          const terminalAction =
            draft.abandonReason ||
            lifecycle.lifecycleKind === "approval_draft"
            ? "abandon_application"
            : "delete_pristine_draft";
          if (input.action !== terminalAction) {
            throw new ConflictException(
              "结算草稿已按另一种方式结束，请刷新后核对"
            );
          }
          return {
            draftId,
            status: "abandoned",
            lifecycleKind: terminalAction === "abandon_application"
              ? "approval_draft"
              : "pristine_draft",
            action: terminalAction,
            abandonedAt: draft.abandonedAt,
            abandonedByUserId: draft.abandonedByUserId,
            reason: draft.abandonReason,
            releasedFinalSettlementOccupancy: draft.isFinal,
            idempotent: true
          };
        }
        if (
          lifecycle.lifecycleKind === "formal_record" ||
          !lifecycle.expectedAction
        ) {
          throw new ConflictException(
            `该结算草稿已形成正式结算，请在正式结算流程中处理：${lifecycle.blockers.join("、")}`
          );
        }
        if (draft.status !== "draft") {
          throw new ConflictException(
            "结算草稿状态已变化，请刷新后按当前状态处理"
          );
        }
        if (draft.revision !== input.expectedRevision) {
          throw new ConflictException("结算草稿已被更新，请刷新后重试");
        }

        const expectedAction = lifecycle.expectedAction;
        if (input.action !== expectedAction) {
          throw new ConflictException(
            expectedAction === "abandon_application"
              ? `结算草稿已留下业务记录，只能放弃申请：${lifecycle.blockers.join("、")}`
              : "当前结算仍是纯净草稿，请刷新后使用“删除草稿”"
          );
        }

        if (expectedAction === "delete_pristine_draft") {
          const [result] = await tx.$queryRaw<Array<{ deleted: boolean }>>(Prisma.sql`
            SELECT public.jg_delete_unsubmitted_settlement(${draftId}, ${actorUserId}, ${input.expectedRevision}::integer) AS deleted
          `);
          if (!result?.deleted) throw new ConflictException("草稿已有提交或正式业务事实，不能删除，请刷新后核对");
          return { draftId, status: "deleted", action: expectedAction, lifecycleKind: "pristine_draft", releasedFinalSettlementOccupancy: draft.isFinal, idempotent: false };
        }

        const now = new Date();
        const updated = await tx.settlementDraft.updateMany({
          where: {
            id: draftId,
            projectId,
            ownerUserId: actorUserId,
            status: "draft",
            revision: input.expectedRevision,
            submittedSettlementId: null
          },
          data: {
            status: "abandoned",
            abandonedAt: now,
            abandonedByUserId: actorUserId,
            abandonReason:
              expectedAction === "abandon_application" ? reason : null,
            revision: { increment: 1 }
          }
        });
        if (updated.count !== 1) {
          throw new ConflictException(
            "结算草稿已被其他操作处理，请刷新后重试"
          );
        }
        if (draft.processId) {
          await this.processes?.voidOpenDraftProcess(
            tx,
            draft.processId,
            draftId,
            actorUserId,
            expectedAction === "abandon_application"
              ? reason
              : "删除纯净结算草稿"
          );
        }
        const invalidatedDocuments =
          await tx.settlementSignedDocument.updateMany({
            where: { settlementDraftId: draftId, status: "active" },
            data: {
              status: "invalidated",
              invalidatedAt: now,
              invalidationReason: "结算申请已放弃，文件作为历史证据保留"
            }
          });
        const draftLines = await tx.settlementDraftLine.findMany({
          where: { settlementDraftId: draftId },
          select: { id: true }
        });
        const invalidatedAttachments = draftLines.length
          ? await tx.settlementLineAttachment.updateMany({
              where: {
                settlementDraftLineId: {
                  in: draftLines.map((line) => line.id)
                },
                status: "active"
              },
              data: { status: "invalidated" }
            })
          : { count: 0 };

        await this.audit.record(tx, {
          actorUserId,
          action: expectedAction === "abandon_application"
            ? "settlement.application.abandon"
            : "settlement.draft.delete",
          businessType: "settlement_draft",
          businessId: draftId,
          metadata: {
            projectId,
            contractId: draft.contractId,
            contractVersionId: draft.contractVersionId,
            isFinal: draft.isFinal,
            blockers: lifecycle.blockers,
            documentCount: lifecycle.facts.historicalEvidenceCount,
            invalidatedDocumentCount: invalidatedDocuments.count,
            invalidatedLineAttachmentCount: invalidatedAttachments.count,
            reason:
              expectedAction === "abandon_application" ? reason : null
          }
        });
        return {
          draftId,
          status: "abandoned",
          lifecycleKind: expectedAction === "abandon_application"
            ? "approval_draft"
            : "pristine_draft",
          action: expectedAction,
          abandonedAt: now,
          abandonedByUserId: actorUserId,
          reason: expectedAction === "abandon_application" ? reason : null,
          blockers: lifecycle.blockers,
          releasedFinalSettlementOccupancy: draft.isFinal,
          idempotent: false
        };
      }, { timeout: 15_000, rethrowRawOnExhausted: true });
    } catch (error) {
      if (
        error instanceof BadRequestException ||
        error instanceof ConflictException ||
        error instanceof ForbiddenException ||
        error instanceof NotFoundException
      ) {
        throw error;
      }
      if (isSettlementDraftSerializationConflict(error)) {
        throw new ConflictException(
          "结算草稿正在被其他操作处理，请刷新后重试"
        );
      }
      throw error;
    }
  }

  private assertOwnedDraft(
    draft:
      | {
          projectId: string;
          ownerUserId: string;
        }
      | null,
    projectId: string,
    actorUserId: string
  ): void {
    if (!draft || draft.projectId !== projectId) {
      throw new NotFoundException("未找到结算草稿，请刷新后重试");
    }
    if (draft.ownerUserId !== actorUserId) {
      throw new ForbiddenException("只能查看和修改本人创建的结算草稿");
    }
  }

  private async draftDocuments(draftId: string) {
    const records = await this.prisma.settlementSignedDocument.findMany({
      where: {
        settlementDraftId: draftId,
        status: "active",
        purpose: { in: ["frozen_counterparty_copy", "counterparty_signed_original"] }
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    });
    const fileIds = [...new Set(records.map((record) => record.fileId))];
    const files = fileIds.length
      ? await this.prisma.fileObject.findMany({
          where: { id: { in: fileIds }, storageStatus: "active" },
          select: {
            id: true,
            originalName: true,
            mimeType: true,
            sizeBytes: true
          }
        })
      : [];
    const fileById = new Map(files.map((file) => [file.id, file]));
    const read = (purpose: "frozen_counterparty_copy" | "counterparty_signed_original") => {
      const record = records.find((candidate) => candidate.purpose === purpose);
      if (!record) return null;
      const file = fileById.get(record.fileId);
      if (!file) return null;
      return {
        id: record.id,
        fileId: file.id,
        fileName: file.originalName,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        pageCount: record.pageCount,
        sourceRevision: record.sourceRevision,
        status: record.status,
        generationStatus: record.generationStatus,
        declaration: record.declarationSnapshot,
        createdAt: record.createdAt.toISOString()
      };
    };
    return {
      frozenDocument: read("frozen_counterparty_copy"),
      counterpartySignedOriginal: read("counterparty_signed_original")
    };
  }

  private readModel<T>(
    draft: T,
    submissionBlockingReason: string | null = null,
    lifecycleOrEvidence: SettlementDraftLifecycleClassification | boolean = false
  ): T & {
    submissionBlockingReason: string | null;
    lifecycleKind: "pristine_draft" | "approval_draft" | "formal_record";
    lifecycleBlockers: string[];
    availableActions: DetailActionReadModel[];
  } {
    const row = draft as T & {
      status?: string;
      revision?: number;
      submittedSettlementId?: string | null;
      submittedAt?: Date | null;
      abandonedAt?: Date | null;
      abandonedByUserId?: string | null;
      abandonReason?: string | null;
      updatedAt?: Date;
    };
    const lifecycle = typeof lifecycleOrEvidence === "boolean"
      ? (() => {
          const isFormal = row.status === "submitted" ||
            Boolean(row.submittedSettlementId) ||
            Boolean(row.submittedAt) ||
            (
              row.status !== undefined &&
              !new Set(["draft", "abandoned"]).has(row.status)
            );
          const hasApplicationEvidence =
            lifecycleOrEvidence || Boolean(row.abandonReason);
          const lifecycleKind = isFormal
            ? "formal_record" as const
            : hasApplicationEvidence
              ? "approval_draft" as const
              : "pristine_draft" as const;
          return {
            lifecycleKind,
            blockers: [] as string[],
            expectedAction:
              row.status === "draft"
                ? lifecycleKind === "approval_draft"
                  ? "abandon_application" as const
                  : "delete_pristine_draft" as const
                : null
          };
        })()
      : lifecycleOrEvidence;
    const availableActions: DetailActionReadModel[] =
      lifecycle.expectedAction === null
        ? []
        : [{
            key: lifecycle.expectedAction,
            label: lifecycle.expectedAction === "delete_pristine_draft"
              ? "删除草稿"
              : "放弃结算申请",
            kind: "danger",
            enabled: true,
            disabledReason: null,
            requiresComment:
              lifecycle.expectedAction === "abandon_application"
          }];
    return {
      ...(JSON.parse(
      JSON.stringify(draft, (_key, value: unknown) =>
        typeof value === "bigint" ? value.toString() : value
      )
      ) as T),
      submissionBlockingReason,
      lifecycleKind: lifecycle.lifecycleKind,
      lifecycleBlockers: lifecycle.blockers,
      availableActions
    };
  }
}
