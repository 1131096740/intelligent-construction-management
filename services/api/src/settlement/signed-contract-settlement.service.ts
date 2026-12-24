import { createHash } from "node:crypto";
import { signedReadWitnessKey } from "./signed-settlement-read-key";
import { isHistoricalUpwardDraft } from "../contract-takeover/historical-upward-authority";
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, Optional, ServiceUnavailableException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { isDirectPaymentContract, normalizeBusinessAmount } from "@jiangkong/shared-domain";
import { AuthService } from "../auth/auth.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { PrismaService } from "../database/prisma.service";
import { fundBalanceWitnessBinding, signFundBalanceWitness } from "../fund-account/fund-balance-witness-signing";
import { loadDownstreamPaymentBasis, orderConfirmedPaymentSettlements, type ConfirmedPaymentSettlement } from "./signed-settlement-payment-basis";
import {
  missingOperatingSourceReplayService,
  OperatingSourceReplayService,
  type OperatingSourceAppendPort
} from "../operating-ledger/operating-source-replay.service";
import { isDownstreamSettlementCostType } from "./settlement-operating-source.adapter";
import { isSettlementDraftSerializationConflict } from "./settlement-draft-lifecycle";
import { assertNoLegacySettlementForSignedPeriod } from "../operating-ledger/settlement-source-dedup";
import { SIGNED_SETTLEMENT_OPERATING_SOURCE_TYPE } from "./signed-settlement-operating-source.adapter";
import { IndependentRejectionNotificationService } from "../approval/independent-rejection-notification.service";
import { loadEffectiveProjectApprovalAssignments } from "../approval/project-approval-assignments";
import { AuditService } from "../audit/audit.service";

export const signedContractKinds = ["downstream", "outside_fact", "upward"] as const;
export type SignedContractKind = typeof signedContractKinds[number];
export const signedSettlementCategories = ["progress", "final"] as const;
export type SignedSettlementCategory = typeof signedSettlementCategories[number];

const money = Prisma.Decimal.clone({ precision: 50 });
type Tx = Prisma.TransactionClient;
type SignedSettlementRelationship = "inside" | "outside" | "upward";
export interface SignedSettlementContractOption { kind: SignedContractKind; id: string; label: string; relationship: SignedSettlementRelationship }
interface SignedSettlementContractDetail {
  contractVersionId: string | null;
  historicalTakeoverId?: string;
  originalFileId: string | null;
  relationship: SignedSettlementRelationship;
  name: string;
  party: string | null;
  counterparty: string;
}

export interface SaveSignedSettlementInput {
  contractKind: SignedContractKind;
  contractId: string;
  number?: string;
  amountYuan?: string;
  fileIds?: string[];
  targetProjectId?: string;
  settlementCategory?: SignedSettlementCategory | null;
  grossAmountYuan?: string | null;
  deductionAmountYuan?: string | null;
  retentionWithheldYuan?: string | null;
  accountingNote?: string | null;
}

@Injectable()
export class SignedContractSettlementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly visibility: ProjectVisibilityService,
    private readonly auth: AuthService,
    @Optional()
    @Inject(OperatingSourceReplayService)
    private readonly operatingSources: OperatingSourceAppendPort =
      missingOperatingSourceReplayService(),
    @Optional()
    private readonly notifications?: IndependentRejectionNotificationService,
    @Optional()
    private readonly audit: AuditService = new AuditService()
  ) {}

  async assertProjectAccess(projectId: string, actor: string) {
    return this.prisma.$transaction(async (tx) => (await this.authorize(tx, projectId, actor)).director);
  }

  async list(projectId: string, actor: string) {
    const unavailable = "已签结算列表暂不可用";
    const key = signedReadWitnessKey(unavailable);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const { database, role, xid, backend, expires } = await fundBalanceWitnessBinding(tx);
        const proof = signFundBalanceWitness(key, ["signed_settlement_list_v1", database, role, xid, backend, expires, projectId, actor]);
        const [result] = await tx.$queryRaw<Array<{ rows: Prisma.JsonObject[] }>>`
          SELECT public.jg_list_signed_settlements_v1(${projectId},${actor},${expires},${proof}) AS rows
        `;
        if (!Array.isArray(result?.rows)) throw new ServiceUnavailableException(unavailable);
        const access = await this.authorize(tx, projectId, actor);
        return result.rows.map(row => ({ ...row,
          canReadAttachments: access.director ||
            (access.staff && (row.ownerUserId === actor || row.state === "confirmed")) }));
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010") {
        const marker = String(error.meta?.message);
        const state = error.meta?.code;
        if (marker.includes("SIGNED_SETTLEMENT_LIST_WITNESS") || state === "42883") throw new ServiceUnavailableException(unavailable);
        if (state === "42501") throw new ForbiddenException("当前岗位无权办理该项目结算");
        if (marker.includes("SIGNED_SETTLEMENT_LIST_PROJECT")) throw new NotFoundException("项目不存在或已停用");
      }
      throw error;
    }
  }

  async attachmentMetadata(projectId: string, settlementId: string, fileId: string, actor: string) {
    const key = signedReadWitnessKey("已签结算附件查阅暂不可用");
    return this.prisma.$transaction(async (tx) => {
      const { database, role, xid, backend, expires } = await fundBalanceWitnessBinding(tx);
      const proof = signFundBalanceWitness(key, [
        "signed_settlement_attachment_metadata_v1", database, role, xid, backend, expires, projectId, settlementId, fileId, actor
      ]);
      const [file] = await tx.$queryRaw<Array<{ fileId: string; originalName: string; mimeType: string }>>`
        SELECT * FROM public.jg_read_signed_settlement_attachment_metadata_v1(
          ${projectId}, ${settlementId}, ${fileId}, ${actor}, ${expires}, ${proof}
        )
      `;
      if (!file) throw new ForbiddenException("当前账号无权读取该已签结算附件");
      return file;
    });
  }

  async contracts(projectId: string, actor: string) {
    return this.prisma.$transaction(async (tx) => {
      const options = await this.contractRead<SignedSettlementContractOption[]>(
        tx, projectId, actor, "picker", null, null
      );
      const downstreamIds = options
        .filter((option) => option.kind === "downstream")
        .map((option) => option.id);
      const outsideFactIds = options
        .filter((option) => option.kind === "outside_fact")
        .map((option) => option.id);
      const [upwardIds, directDownstreamIds, directOutsideFactIds] = await Promise.all([
        this.findHistoricalUpwardContractIds(tx, downstreamIds),
        this.findDirectPaymentDownstreamContractIds(tx, downstreamIds),
        this.findDirectPaymentOutsideFactIds(tx, projectId, outsideFactIds)
      ]);
      if (!upwardIds.size && !directDownstreamIds.size && !directOutsideFactIds.size) {
        return options;
      }
      return options.filter(
        (option) =>
          !(option.kind === "downstream" && (upwardIds.has(option.id) || directDownstreamIds.has(option.id))) &&
          !(option.kind === "outside_fact" && directOutsideFactIds.has(option.id))
      );
    });
  }

  async overview(projectId: string, actor: string, contractKind: SignedContractKind, contractId: string) {
    return this.prisma.$transaction(async (tx) => {
      const access = await this.authorize(tx, projectId, actor);
      await this.assertNotHistoricalUpwardAsDownstream(tx, contractKind, contractId);
      const projection = await this.confirmedProjection(tx, projectId, actor, contractKind, contractId, "overview");
      const retentionWithheldYuan = projection.retentionWithheldYuan ?? "0.0000";
      const payableYuan = projection.payableYuan ?? projection.confirmedYuan;
      const contract = await this.contractRead<SignedSettlementContractDetail>(tx, projectId, actor, "overview", contractKind, contractId);
      return {
        ...contract,
        confirmedYuan: projection.confirmedYuan,
        retentionWithheldYuan,
        payableYuan,
        canRegister: access.staff || access.director
      };
    });
  }

  async paymentBasis(projectId: string, actor: string, contractKind: SignedContractKind, contractId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.assertNotHistoricalUpwardAsDownstream(tx, contractKind, contractId);
      const projection = await this.confirmedProjection(tx, projectId, actor, contractKind, contractId, "payment");
      const { confirmedYuan, canReadSignedAttachments, rows } = projection;
      const retentionWithheldYuan = projection.retentionWithheldYuan ?? "0.0000";
      const payableYuan = projection.payableYuan ?? confirmedYuan;
      const hasProjectionRetention =
        projection.retentionWithheldYuan !== undefined || projection.payableYuan !== undefined;
      const contract = await this.contractRead<SignedSettlementContractDetail>(tx, projectId, actor, "payment", contractKind, contractId);
      const entries: ConfirmedPaymentSettlement[] = rows.map(row => ({
        ...row, confirmedAt: new Date(row.confirmedAt), source: "signed_registration",
        attachmentFileIds: canReadSignedAttachments ? row.attachmentFileIds : []
      }));
      let contractAttachmentIds: string[] = [];
      let downstreamCapacity: Awaited<ReturnType<typeof loadDownstreamPaymentBasis>>["capacity"] | null = null;
      let paymentAgreementText: string | null = null;
      if (contract.contractVersionId && contractKind !== "upward") {
        const basis = await loadDownstreamPaymentBasis(
          tx,
          projectId,
          contractId,
          contract.contractVersionId,
          confirmedYuan,
          canReadSignedAttachments,
          hasProjectionRetention
            ? { retentionWithheldYuan, payableYuan }
            : undefined
        );
        entries.push(...basis.legacyConfirmed);
        contractAttachmentIds = basis.contractAttachmentIds;
        downstreamCapacity = basis.capacity;
        paymentAgreementText = basis.paymentAgreementText;
      } else if (!contract.historicalTakeoverId) {
        const historical = await tx.projectAffiliateSettlementFact.findMany({
          where: { projectId, status: "confirmed", confirmedAt: { not: null }, ...(contractKind === "upward"
            ? { affiliateCompanyContractId: contractId }
            : { contractLedgerId: contractId, affiliateCompanyContractId: null }) },
          select: { id: true, periodLabel: true, amountCents: true, effectDirection: true, confirmedAt: true, evidenceFileId: canReadSignedAttachments }
        });
        entries.push(...historical.map(r => ({
          id: r.id, number: r.periodLabel, amountYuan: new money((r.effectDirection === "decrease" ? -r.amountCents : r.amountCents).toString()).div(100).toFixed(4),
          confirmedAt: r.confirmedAt!, confirmationNo: null, source: "legacy" as const, attachmentFileIds: canReadSignedAttachments && r.evidenceFileId ? [r.evidenceFileId] : []
        })));
        contractAttachmentIds = canReadSignedAttachments && contract.originalFileId ? [contract.originalFileId] : [];
      }
      const [latestConfirmed = null, ...confirmedHistory] = orderConfirmedPaymentSettlements(entries);
      return {
        latestConfirmed,
        confirmedHistory,
        contractAttachmentIds,
        canReadSignedAttachments,
        confirmedYuan,
        retentionWithheldYuan,
        payableYuan,
        downstreamCapacity,
        paymentAgreementText
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async save(projectId: string, actor: string, input: SaveSignedSettlementInput, id?: string, revision?: number) {
    const number = input.number?.trim() || null;
    const normalizedAmount = normalizeAmount(input.amountYuan);
    if (normalizedAmount !== null) {
      assertValidSignedSettlementAmount(normalizedAmount);
    }
    const accounting = normalizeAccountingInput(input, normalizedAmount);
    const amountYuan = normalizedAmount?.toFixed(4) ?? null;
    const fileIds = input.fileIds ?? [];
    if (new Set(fileIds).size !== fileIds.length) throw new BadRequestException("已签附件不能重复");
    const key = draftWriteWitnessKey("已签结算草稿保存暂不可用");

    const settlementId = id ?? null;
    const expectedRevision = revision ?? null;
    const effectiveProjectId = input.targetProjectId?.trim() || projectId;
    const { contractKind, contractId } = input;
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.assertNotHistoricalUpwardAsDownstream(tx, contractKind, contractId);
        await this.assertNotDirectPaymentContract(tx, effectiveProjectId, contractKind, contractId);

        let effectiveFileIds = fileIds;
        let projectChanged = false;
        let attachmentsClearedOnProjectSwitch = false;
        let clearedAttachmentCount = 0;

        if (settlementId && typeof tx.signedContractSettlement?.findUnique === "function") {
          const existing = await tx.signedContractSettlement.findUnique({
            where: { id: settlementId },
            select: {
              id: true,
              projectId: true,
              attachments: { select: { fileId: true } }
            }
          });
          if (existing && existing.projectId !== effectiveProjectId) {
            projectChanged = true;
            const oldBoundFileIds = new Set((existing.attachments ?? []).map((item) => item.fileId));
            let nextFileIds = fileIds.filter((fileId) => !oldBoundFileIds.has(fileId));
            if (nextFileIds.length > 0 && typeof tx.fileObject?.findMany === "function") {
              const targetPrefix = `uploads/signed-contract-settlement/${createHash("sha256").update(effectiveProjectId, "utf8").digest("hex")}/`;
              const matchedFiles = await tx.fileObject.findMany({
                where: { id: { in: nextFileIds } },
                select: { id: true, objectKey: true }
              });
              const validTargetIds = new Set(
                matchedFiles
                  .filter((file) => typeof file.objectKey === "string" && file.objectKey.startsWith(targetPrefix))
                  .map((file) => file.id)
              );
              nextFileIds = nextFileIds.filter((fileId) => validTargetIds.has(fileId));
            }
            const droppedFromInput = fileIds.length - nextFileIds.length;
            clearedAttachmentCount = Math.max(oldBoundFileIds.size, droppedFromInput);
            attachmentsClearedOnProjectSwitch = clearedAttachmentCount > 0;
            effectiveFileIds = nextFileIds;
          }
        }

        const files = JSON.stringify(effectiveFileIds);
        const accountingJson = JSON.stringify(accounting);
        const { database, role, xid, backend, expires } = await fundBalanceWitnessBinding(tx);
        const proof = signFundBalanceWitness(key, [
          "signed_settlement_draft_save_v2", database, role, xid, backend, expires, effectiveProjectId, actor,
          settlementId, expectedRevision?.toString() ?? null, contractKind, contractId, number, amountYuan, files, accountingJson
        ]);
        const [saved] = await tx.$queryRaw<Array<{ draft: Prisma.JsonObject }>>`
          SELECT public.jg_save_signed_settlement_draft_v2(
            ${effectiveProjectId},${actor},${settlementId},${expectedRevision}::integer,${contractKind},${contractId},
            ${number},${amountYuan},${files},${expires},${proof},${accountingJson}
          ) AS draft
        `;
        if (!saved?.draft) throw new ServiceUnavailableException("已签结算草稿保存暂不可用");
        if (!projectChanged) {
          return saved.draft;
        }
        return {
          ...saved.draft,
          projectChanged: true,
          attachmentsClearedOnProjectSwitch,
          clearedAttachmentCount,
          reuploadAttachmentsRequired: attachmentsClearedOnProjectSwitch
        };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010") {
        const marker = String(error.meta?.message);
        const state = error.meta?.code;
        if (marker.includes("SIGNED_SETTLEMENT_DRAFT_WITNESS") || state === "42883") throw new ServiceUnavailableException("已签结算草稿保存暂不可用");
        if (marker.includes("SIGNED_SETTLEMENT_DRAFT_OWNER")) throw new ForbiddenException("仅原制单人可修改结算");
        if (state === "42501") throw new ForbiddenException("当前岗位无权办理该项目结算");
        if (marker.includes("SIGNED_SETTLEMENT_DRAFT_MISSING")) throw new NotFoundException("结算记录不存在");
        if (state === "P0002") throw new NotFoundException("该项目下未找到可登记结算的已生效合同");
        if (marker.includes("SIGNED_SETTLEMENT_DRAFT_CONTRACT_ALIAS")) throw new ConflictException("该表外合同已有旧对上关联，请先核对原签约关系");
        if (marker.includes("SIGNED_SETTLEMENT_DRAFT_CONFLICT")) throw new ConflictException("结算已更新或当前不可修改，请刷新后重试");
        if (state === "23505") throw new ConflictException("已签原件已用于其他结算，请重新上传");
        if (marker.includes("SIGNED_SETTLEMENT_DRAFT_FILE") || marker.includes("signed_settlement_attachment_eligibility")) {
          throw new BadRequestException("请上传本账号在当前项目的可用已签 PDF 或照片");
        }
        if (state === "22023") throw new BadRequestException("请核对结算金额、版本和附件");
      }
      throw error;
    }
  }

  async submit(projectId: string, id: string, actor: string, revision: number) {
    const unavailable = "已签结算草稿提交暂不可用";
    const key = draftWriteWitnessKey(unavailable);
    try {
      let noticeQueued = false;
      const submitted = await this.prisma.$transaction(async (tx) => {
        noticeQueued = false;
        if (typeof tx.signedContractSettlement?.findFirst === "function") {
          const row = await tx.signedContractSettlement.findFirst({
            where: { id, projectId },
            select: { id: true, state: true, revision: true, ownerUserId: true, amountYuan: true }
          });
          if (row && row.ownerUserId === actor && (row.state === "draft" || row.state === "returned") && row.revision === revision && row.amountYuan !== null && row.amountYuan !== undefined) {
            assertValidSignedSettlementAmount(new Prisma.Decimal(row.amountYuan.toString()));
          }
        }
        const { database, role, xid, backend, expires } = await fundBalanceWitnessBinding(tx);
        const proof = signFundBalanceWitness(key, [
          "signed_settlement_draft_submit_v1", database, role, xid, backend, expires, projectId, id, actor, revision.toString()
        ]);
        const [result] = await tx.$queryRaw<Array<{ submitted: Prisma.JsonObject }>>`
          SELECT public.jg_submit_signed_settlement_draft_v1(${projectId},${id},${actor},${revision}::integer,${expires},${proof}) AS submitted
        `;
        if (!result?.submitted) throw new ServiceUnavailableException(unavailable);
        if (typeof result.submitted.amountYuan === "string" && result.submitted.amountYuan.trim()) {
          // Re-check under the SQL routine's FOR UPDATE lock so concurrent saves cannot slip past pre-check.
          assertValidSignedSettlementAmount(new Prisma.Decimal(result.submitted.amountYuan));
        }
        if (this.notifications) {
          const directors = await loadEffectiveProjectApprovalAssignments(
            tx,
            projectId,
            ["contract_director"],
            undefined,
            false
          );
          noticeQueued = await this.notifications.queueDuty(tx, {
            domain: "settlement",
            reviewKind: "signed_settlement",
            businessId: id,
            recipientUserIds: directors.filter(row => row.userIsActive).map(row => row.userId),
            actorUserId: actor,
            eventKey: `submit:${revision}`
          });
        }
        return result.submitted;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
      if (noticeQueued) void this.notifications?.afterCommit();
      return submitted;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010") {
        const marker = String(error.meta?.message);
        const state = error.meta?.code;
        if (marker.includes("SIGNED_SETTLEMENT_SUBMIT_WITNESS") || state === "42883") throw new ServiceUnavailableException(unavailable);
        if (marker.includes("SIGNED_SETTLEMENT_SUBMIT_OWNER")) throw new ForbiddenException("仅原制单人可修改或提交结算");
        if (state === "42501") throw new ForbiddenException("当前岗位无权办理该项目结算");
        if (marker.includes("SIGNED_SETTLEMENT_SUBMIT_MISSING")) throw new NotFoundException("结算记录不存在");
        if (state === "P0002") throw new NotFoundException("该项目下未找到可登记结算的已生效合同");
        if (marker.includes("SIGNED_SETTLEMENT_SUBMIT_ALIAS")) throw new ConflictException("该表外合同已有旧对上关联，请先核对原签约关系");
        if (marker.includes("SIGNED_SETTLEMENT_SUBMIT_LEGACY")) throw new ConflictException("历史结算起点或方向待核对");
        if (marker.includes("SIGNED_SETTLEMENT_SUBMIT_CONFLICT")) throw new ConflictException("结算已更新或当前不可提交，请刷新后重试");
        if (marker.includes("SIGNED_SETTLEMENT_SUBMIT_CAPACITY")) throw new ConflictException("已确认金额不足以冲减，请核对待复核结算");
        if (marker.includes("SIGNED_SETTLEMENT_SUBMIT_FILE")) throw new BadRequestException("请上传可用的已签附件，原件变更时须重新上传");
        if (marker.includes("SIGNED_SETTLEMENT_SUBMIT_REQUIRED")) throw new BadRequestException("请填写结算编号和非零本期金额");
      }
      throw error;
    }
  }

  async deleteDraft(projectId: string, id: string, actor: string, revision: number) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.authorize(tx, projectId, actor);
        if (typeof tx.$queryRaw === "function") {
          await tx.$queryRaw(Prisma.sql`SELECT "id" FROM public."SignedContractSettlement" WHERE "id" = ${id} AND "projectId" = ${projectId} FOR UPDATE`);
        }
        const row = await tx.signedContractSettlement.findFirst({
          where: { id, projectId },
          select: {
            id: true,
            projectId: true,
            contractKind: true,
            contractId: true,
            ownerUserId: true,
            number: true,
            amountYuan: true,
            settlementCategory: true,
            grossAmountYuan: true,
            deductionAmountYuan: true,
            retentionWithheldYuan: true,
            retentionReleasedYuan: true,
            payableAmountYuan: true,
            accountingNote: true,
            state: true,
            revision: true
          }
        });
        if (!row) throw new NotFoundException("结算记录不存在");
        if (row.ownerUserId !== actor) throw new ForbiddenException("仅原制单人可删除该已签结算草稿");
        if (row.state !== "draft" && row.state !== "returned") {
          throw new ConflictException("仅草稿或已驳回的结算单可删除，待复核请先撤回，已确认结算不能删除");
        }
        if (row.revision !== revision) {
          throw new ConflictException("结算已更新，请刷新后重试");
        }
        await tx.signedContractSettlementAttachment.deleteMany({ where: { settlementId: id } });
        const deleted = await tx.signedContractSettlement.deleteMany({
          where: { id, projectId, ownerUserId: actor, state: row.state, revision }
        });
        if (deleted.count !== 1) {
          throw new ConflictException("结算已更新，请刷新后重试");
        }
        await this.audit.record(tx, {
          actorUserId: actor,
          action: "settlement.signed_draft_deleted",
          businessType: "settlement",
          businessId: id,
          metadata: {
            projectId,
            contractKind: row.contractKind,
            contractId: row.contractId,
            number: row.number,
            amountYuan: row.amountYuan?.toString() ?? null,
            previousState: row.state,
            revision
          }
        });
        return { id, deleted: true, state: row.state };
      });
    } catch (error) {
      if (isSettlementDraftSerializationConflict(error)) {
        throw new ConflictException("已签结算遇到并发操作，请刷新后重试");
      }
      if (isPermissionDeniedError(error)) {
        throw new ServiceUnavailableException("当前数据库权限暂不支持直接删除已签结算草稿，请联系管理员");
      }
      throw error;
    }
  }

  async withdraw(projectId: string, id: string, actor: string, revision: number) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const access = await this.authorize(tx, projectId, actor);
        if (typeof tx.$queryRaw === "function") {
          await tx.$queryRaw(Prisma.sql`SELECT "id" FROM public."SignedContractSettlement" WHERE "id" = ${id} AND "projectId" = ${projectId} FOR UPDATE`);
        }
        const row = await tx.signedContractSettlement.findFirst({
          where: { id, projectId },
          select: {
            id: true,
            projectId: true,
            contractKind: true,
            contractId: true,
            ownerUserId: true,
            number: true,
            amountYuan: true,
            settlementCategory: true,
            grossAmountYuan: true,
            deductionAmountYuan: true,
            retentionWithheldYuan: true,
            retentionReleasedYuan: true,
            payableAmountYuan: true,
            accountingNote: true,
            state: true,
            revision: true,
            confirmationNo: true,
            createdAt: true,
            attachments: {
              select: {
                fileId: true,
                file: {
                  select: {
                    id: true,
                    originalName: true,
                    mimeType: true
                  }
                }
              },
              orderBy: { fileId: "asc" }
            }
          }
        });
        if (!row) throw new NotFoundException("结算记录不存在");
        if (row.ownerUserId !== actor) throw new ForbiddenException("仅原制单人可撤回待复核结算");
        if (row.state !== "pending_review") {
          throw new ConflictException("仅待复核状态的结算单可撤回");
        }
        if (row.revision !== revision) {
          throw new ConflictException("结算已更新，请刷新后重试");
        }
        const now = new Date();
        const updated = await tx.signedContractSettlement.updateMany({
          where: { id, projectId, ownerUserId: actor, state: "pending_review", revision },
          data: {
            state: "draft",
            submittedAt: null,
            reviewedAt: null,
            reviewedByUserId: null,
            reviewReason: null,
            revision: { increment: 1 },
            updatedAt: now
          }
        });
        if (updated.count !== 1) {
          throw new ConflictException("结算已更新，请刷新后重试");
        }
        const nextRevision = revision + 1;
        await this.audit.record(tx, {
          actorUserId: actor,
          action: "settlement.signed_withdrawn",
          businessType: "settlement",
          businessId: id,
          metadata: {
            projectId,
            contractKind: row.contractKind,
            contractId: row.contractId,
            number: row.number,
            amountYuan: row.amountYuan?.toString() ?? null,
            previousState: "pending_review",
            revision,
            nextRevision
          }
        });
        const attachments = (row.attachments ?? [])
          .map((item) => ({
            fileId: item.file?.id ?? item.fileId,
            originalName: item.file?.originalName ?? "",
            mimeType: item.file?.mimeType ?? ""
          }))
          .sort((a, b) => a.fileId.localeCompare(b.fileId));
        return {
          id: row.id,
          projectId: row.projectId,
          contractKind: row.contractKind,
          contractId: row.contractId,
          ownerUserId: row.ownerUserId,
          number: row.number,
          amountYuan:
            row.amountYuan == null
              ? null
              : typeof row.amountYuan.toFixed === "function"
                ? row.amountYuan.toFixed(4)
                : row.amountYuan.toString(),
          settlementCategory: row.settlementCategory ?? null,
          grossAmountYuan: formatOptionalDecimal4(row.grossAmountYuan),
          deductionAmountYuan: formatDecimal4OrZero(row.deductionAmountYuan),
          retentionWithheldYuan: formatDecimal4OrZero(row.retentionWithheldYuan),
          retentionReleasedYuan: formatDecimal4OrZero(row.retentionReleasedYuan),
          payableAmountYuan: computeWithdrawnPayableYuan(row),
          accountingNote: row.accountingNote ?? null,
          state: "draft" as const,
          revision: nextRevision,
          confirmationNo: row.confirmationNo != null ? row.confirmationNo.toString() : null,
          ...(row.createdAt instanceof Date ? { createdAt: row.createdAt.toISOString() } : {}),
          updatedAt: now.toISOString(),
          submittedAt: null,
          reviewedAt: null,
          reviewedByUserId: null,
          reviewReason: null,
          attachments,
          canUpdate: true,
          canReview: false,
          canReadAttachments: access.director || (access.staff && row.ownerUserId === actor),
          selfReview: row.ownerUserId === actor
        };
      });
    } catch (error) {
      if (isSettlementDraftSerializationConflict(error)) {
        throw new ConflictException("已签结算遇到并发操作，请刷新后重试");
      }
      if (isPermissionDeniedError(error)) {
        throw new ServiceUnavailableException("当前数据库权限暂不支持直接撤回待复核结算，请联系管理员");
      }
      throw error;
    }
  }

  async review(projectId: string, id: string, actor: string, revision: number, decision: "confirm" | "return", reason?: string, password?: string) {
    const reviewReason = reason?.trim() || null;
    if (decision === "return" && !reviewReason) throw new BadRequestException("请填写驳回原因");
    const unavailable = "已签结算复核暂不可用";
    const key = draftWriteWitnessKey(unavailable);
    let skipPasswordForPreCheckedNonSelfOrReplay = false;
    if (
      typeof (this.prisma as unknown as { signedContractSettlement?: { findFirst?: unknown } })?.signedContractSettlement?.findFirst === "function" &&
      typeof this.visibility?.effectiveRoleKeysByProjectInTransaction === "function"
    ) {
      const rolesMap = await this.visibility.effectiveRoleKeysByProjectInTransaction(
        this.prisma as unknown as Tx,
        actor,
        [projectId]
      );
      const roles = rolesMap.get(projectId) ?? [];
      if (!roles.includes("contract_director")) {
        throw new ForbiddenException("仅合同部主管可复核已签结算");
      }
      const row = await this.prisma.signedContractSettlement.findFirst({
        where: { id, projectId },
        select: { id: true, state: true, revision: true, ownerUserId: true }
      });
      if (row === null) {
        throw new NotFoundException("结算记录不存在");
      }
      if (row) {
        if (row.state === "confirmed" || row.state === "returned") {
          skipPasswordForPreCheckedNonSelfOrReplay = true;
        } else if (typeof row.revision === "number" && row.revision !== revision) {
          throw new ConflictException("结算已更新或当前不可提交，请刷新后重试");
        } else if (row.ownerUserId === actor && !password?.trim()) {
          throw new BadRequestException("自审须填写原因并确认本人密码");
        }
      }
    }
    let credential: string | null = null;
    if (password?.trim() && !skipPasswordForPreCheckedNonSelfOrReplay) {
      const account = await this.prisma.user.findUnique({ where: { id: actor }, select: { isActive: true, passwordHash: true } });
      await this.auth.confirmPassword(actor, password, { user: { findUnique: async () => account } });
      credential = account?.passwordHash ?? null;
    }
    try {
      let rejectionQueued = false;
      const reviewed = await this.prisma.$transaction(async (tx) => {
        rejectionQueued = false;
        const { database, role, xid, backend, expires } = await fundBalanceWitnessBinding(tx);
        const proof = signFundBalanceWitness(key, [
          "signed_settlement_draft_review_v1", database, role, xid, backend, expires, projectId, id, actor, revision.toString(),
          decision, reviewReason, credential ? "proven" : "none", credential
        ]);
        const [result] = await tx.$queryRaw<Array<{ reviewed: Prisma.JsonObject }>>`
          SELECT public.jg_review_signed_settlement_draft_v1(
            ${projectId},${id},${actor},${revision}::integer,${decision},${reviewReason},${credential !== null},${expires},${proof}
          ) AS reviewed
        `;
        if (!result?.reviewed) throw new ServiceUnavailableException(unavailable);
        if (decision === "return" && this.notifications) {
          const row = await tx.signedContractSettlement.findUnique({
            where: { id },
            select: { ownerUserId: true }
          });
          rejectionQueued = await this.notifications.queueRejection(tx, {
            domain: "settlement",
            reviewKind: "signed_settlement",
            businessId: id,
            recipientUserId: row?.ownerUserId,
            actorUserId: actor,
            eventKey: `return:${revision}`
          });
        }
        if (isOperatingSettlement(result.reviewed)) {
          await this.assertNoCrossSourceSettlement(tx, projectId, result.reviewed);
          await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
            tx,
            {
              projectId,
              sourceType: SIGNED_SETTLEMENT_OPERATING_SOURCE_TYPE,
              sourceBusinessId: id
            },
            actor
          );
        }
        return result.reviewed;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
      if (rejectionQueued) void this.notifications?.afterCommit();
      return reviewed;
    } catch (error) {
      if (isSettlementDraftSerializationConflict(error)) {
        throw new ConflictException("已签结算遇到并发操作，请刷新后重试");
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010") {
        const marker = String(error.meta?.message);
        const state = error.meta?.code;
        if (marker.includes("SIGNED_SETTLEMENT_REVIEW_UNAVAILABLE") || marker.includes("SIGNED_SETTLEMENT_REVIEW_WITNESS") || state === "42883") {
          throw new ServiceUnavailableException(unavailable);
        }
        if (state === "42501") throw new ForbiddenException("仅合同部主管可复核已签结算");
        if (marker.includes("SIGNED_SETTLEMENT_REVIEW_MISSING")) throw new NotFoundException("结算记录不存在");
        if (state === "P0002") throw new NotFoundException("该项目下未找到可登记结算的已生效合同");
        if (marker.includes("SIGNED_SETTLEMENT_REVIEW_SELF")) throw new BadRequestException("自审须填写原因并确认本人密码");
        if (marker.includes("SIGNED_SETTLEMENT_REVIEW_REASON")) throw new BadRequestException("请填写驳回原因");
        if (marker.includes("SIGNED_SETTLEMENT_REVIEW_CREDENTIAL")) throw new ConflictException("登录凭据已更新，请重新确认本人密码");
        if (marker.includes("SIGNED_SETTLEMENT_REVIEW_ALIAS")) throw new ConflictException("该表外合同已有旧对上关联，请先核对原签约关系");
        if (marker.includes("SIGNED_SETTLEMENT_REVIEW_LEGACY")) throw new ConflictException("历史结算起点或方向待核对");
        if (marker.includes("SIGNED_SETTLEMENT_REVIEW_CONFLICT")) throw new ConflictException("当前结算不可复核，请刷新");
        if (marker.includes("SIGNED_SETTLEMENT_REVIEW_CAPACITY")) throw new ConflictException("本次冲减后累计结算不得小于零，请核对已确认金额");
        if (marker.includes("SIGNED_SETTLEMENT_REVIEW_OPERATING_RANGE")) throw new BadRequestException("本次结算的累计待付变化超出可登记范围，请核对原始金额");
        if (marker.includes("SIGNED_SETTLEMENT_REVIEW_FILE")) throw new BadRequestException("请上传可用的已签附件，原件变更时须重新上传");
        if (marker.includes("SIGNED_SETTLEMENT_REVIEW_REQUIRED")) throw new BadRequestException("请填写结算编号和非零本期金额");
      }
      throw error;
    }
  }

  /**
   * 同一合同版本、同一结算期次只能由一个结算入口计成本。旧 `Settlement`
   * 与新 `SignedContractSettlement` 各有独立唯一键，数据库无法互相约束；
   * 在确认事务内做 fail-closed 守卫，冲突时整笔复核（含审计）回滚。
   */
  private async assertNoCrossSourceSettlement(
    tx: Tx,
    projectId: string,
    reviewed: Prisma.JsonObject
  ) {
    const frozen = reviewed.confirmedContractSource;
    if (!frozen || typeof frozen !== "object" || Array.isArray(frozen)) return;
    const sourceRecordId = (frozen as Prisma.JsonObject).sourceRecordId;
    if (
      (reviewed.contractKind !== "downstream" && typeof (frozen as Prisma.JsonObject).historicalTakeoverId !== "string") ||
      typeof sourceRecordId !== "string" ||
      typeof reviewed.number !== "string" ||
      typeof reviewed.contractId !== "string"
    ) {
      // Current upward / outside_fact use their own qualified contract facts.
      return;
    }
    try {
      await assertNoLegacySettlementForSignedPeriod(tx, {
        projectId,
        contractId: reviewed.contractId,
        contractVersionId: sourceRecordId,
        period: reviewed.number
      });
    } catch (error) {
      throw new ConflictException((error as Error).message);
    }
  }

  private async findHistoricalUpwardContractIds(
    tx: Tx,
    contractIds: string[]
  ): Promise<Set<string>> {
    const upwardIds = new Set<string>();
    if (!contractIds.length || typeof tx.contractVersion?.findMany !== "function") {
      return upwardIds;
    }
    const versions = await tx.contractVersion.findMany({
      where: {
        contractId: { in: contractIds },
        status: { in: ["effective", "superseded"] }
      },
      orderBy: [{ contractId: "asc" }, { versionNo: "desc" }],
      select: { contractId: true, draftData: true }
    });
    for (const version of versions) {
      if (upwardIds.has(version.contractId)) continue;
      if (isHistoricalUpwardDraft(version.draftData)) {
        upwardIds.add(version.contractId);
      }
    }
    return upwardIds;
  }

  private async assertNotHistoricalUpwardAsDownstream(
    tx: Tx,
    contractKind: SignedContractKind,
    contractId: string
  ) {
    if (contractKind !== "downstream") return;
    const upwardIds = await this.findHistoricalUpwardContractIds(tx, [contractId]);
    if (upwardIds.has(contractId)) {
      throw new BadRequestException("该合同为历史接管对上合同，不能按表内下游合同登记或读取结算");
    }
  }

  private async findDirectPaymentDownstreamContractIds(
    tx: Tx,
    contractIds: string[]
  ): Promise<Set<string>> {
    const directIds = new Set<string>();
    if (
      !contractIds.length ||
      typeof tx.contract?.findMany !== "function" ||
      typeof tx.contractVersion?.findMany !== "function"
    ) {
      return directIds;
    }
    const [contracts, versions] = await Promise.all([
      tx.contract.findMany({
        where: { id: { in: contractIds } },
        select: { id: true, contractTypeKey: true }
      }),
      tx.contractVersion.findMany({
        where: { contractId: { in: contractIds }, status: "effective" },
        orderBy: [{ contractId: "asc" }, { versionNo: "desc" }],
        select: { contractId: true, settlementMode: true }
      })
    ]);
    const modeByContract = new Map<string, string | null>();
    for (const version of versions) {
      if (!modeByContract.has(version.contractId)) {
        modeByContract.set(version.contractId, version.settlementMode ?? null);
      }
    }
    for (const contract of contracts) {
      const mode = modeByContract.get(contract.id) ?? null;
      if (isDirectPaymentContract(contract.contractTypeKey, mode)) {
        directIds.add(contract.id);
      }
    }
    return directIds;
  }

  private async findDirectPaymentOutsideFactIds(
    tx: Tx,
    projectId: string,
    ledgerIds: string[]
  ): Promise<Set<string>> {
    const directIds = new Set<string>();
    if (
      !ledgerIds.length ||
      typeof tx.projectAffiliateContractFact?.findMany !== "function"
    ) {
      return directIds;
    }
    const facts = await tx.projectAffiliateContractFact.findMany({
      where: {
        projectId,
        ledgerId: { in: ledgerIds },
        entryKind: "original",
        status: "confirmed"
      },
      select: { ledgerId: true, contractType: true }
    });
    for (const fact of facts) {
      if (isDirectPaymentContract(fact.contractType)) {
        directIds.add(fact.ledgerId);
      }
    }
    return directIds;
  }

  private async assertNotDirectPaymentContract(
    tx: Tx,
    projectId: string,
    contractKind: SignedContractKind,
    contractId: string
  ) {
    if (contractKind === "downstream") {
      const directIds = await this.findDirectPaymentDownstreamContractIds(tx, [contractId]);
      if (directIds.has(contractId)) {
        throw new BadRequestException("直接付款合同按合同约定申请付款，不办理结算");
      }
    } else if (contractKind === "outside_fact") {
      const directIds = await this.findDirectPaymentOutsideFactIds(tx, projectId, [contractId]);
      if (directIds.has(contractId)) {
        throw new BadRequestException("直接付款合同按合同约定申请付款，不办理结算");
      }
    }
  }

  private async authorize(tx: Tx, projectId: string, actor: string) {
    const roles = (await this.visibility.effectiveRoleKeysByProjectInTransaction(tx, actor, [projectId])).get(projectId) ?? [];
    const director = roles.includes("contract_director");
    const staff = roles.includes("contract_staff");
    if (!director && !staff) throw new ForbiddenException("当前岗位无权办理该项目结算");
    if (!await tx.project.findFirst({ where: { id: projectId, isActive: true }, select: { id: true } })) {
      throw new NotFoundException("项目不存在或已停用");
    }
    return { director, staff };
  }

  private async contractRead<T>(tx: Tx, projectId: string, actor: string, view: "picker" | "overview" | "payment",
    contractKind: SignedContractKind | null, contractId: string | null) {
    const unavailable = "结算合同资料暂不可用";
    const key = signedReadWitnessKey(unavailable);
    const { database, role, xid, backend, expires } = await fundBalanceWitnessBinding(tx);
    const proof = signFundBalanceWitness(key, [
      "signed_settlement_contract_read_v1", database, role, xid, backend, expires, projectId, actor, view, contractKind, contractId
    ]);
    try {
      const [read] = await tx.$queryRaw<Array<{ result: T }>>`
        SELECT public.jg_signed_settlement_contract_read_v1(
          ${projectId},${actor},${view},${contractKind},${contractId},${expires},${proof}
        ) AS result
      `;
      if (read?.result == null) throw new ServiceUnavailableException(unavailable);
      return read.result;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010") {
        const marker = String(error.meta?.message);
        const state = error.meta?.code;
        if (marker.includes("SIGNED_SETTLEMENT_CONTRACT_READ_WITNESS") || state === "42883") throw new ServiceUnavailableException(unavailable);
        if (state === "42501") throw new ForbiddenException("当前岗位无权办理该项目结算");
        if (marker.includes("SIGNED_SETTLEMENT_CONTRACT_READ_PROJECT")) throw new NotFoundException("项目不存在或已停用");
        if (marker.includes("SIGNED_SETTLEMENT_CONTRACT_READ_MISSING")) throw new NotFoundException("该项目下未找到可登记结算的已生效合同");
        if (marker.includes("SIGNED_SETTLEMENT_CONTRACT_READ_ALIAS")) throw new ConflictException("该表外合同已有旧对上关联，请先核对原签约关系");
      }
      throw error;
    }
  }

  private async confirmedProjection(tx: Tx, projectId: string, actor: string, contractKind: SignedContractKind, contractId: string, view: "overview" | "payment") {
    const unavailable = "已确认结算依据暂不可用";
    const key = signedReadWitnessKey(unavailable);
    const { database, role, xid, backend, expires } = await fundBalanceWitnessBinding(tx);
    const proof = signFundBalanceWitness(key, [
      "signed_settlement_confirmed_projection_v1", database, role, xid, backend, expires, projectId, actor, contractKind, contractId, view
    ]);
    try {
      const [result] = await tx.$queryRaw<Array<{ projection: {
        confirmedYuan: string;
        retentionWithheldYuan?: string;
        payableYuan?: string;
        canReadSignedAttachments: boolean;
        rows: Array<Omit<ConfirmedPaymentSettlement, "source" | "confirmedAt"> & { confirmedAt: string }>;
      } }>>`
        SELECT public.jg_signed_settlement_confirmed_projection_v1(
          ${projectId},${actor},${contractKind},${contractId},${view},${expires},${proof}
        ) AS projection
      `;
      if (!result?.projection) throw new ServiceUnavailableException(unavailable);
      return result.projection;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010") {
        const marker = String(error.meta?.message);
        const state = error.meta?.code;
        if (marker.includes("SIGNED_SETTLEMENT_PROJECTION_WITNESS") || state === "42883") throw new ServiceUnavailableException(unavailable);
        if (state === "42501") throw new ForbiddenException("当前岗位无权办理该项目结算");
        if (marker.includes("SIGNED_SETTLEMENT_PROJECTION_PROJECT")) throw new NotFoundException("项目不存在或已停用");
        if (marker.includes("SIGNED_SETTLEMENT_PROJECTION_LEGACY")) throw new ConflictException("历史结算起点或方向待核对");
        if (marker.includes("SIGNED_SETTLEMENT_PROJECTION_RECORD")) throw new ConflictException("已确认结算的编号、金额或确认顺序待核对");
      }
      throw error;
    }
  }

}

function draftWriteWitnessKey(unavailable: string) {
  const key = process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY;
  if (!key || !/^[a-f0-9]{64}$/u.test(key) || key === process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY ||
      key === process.env.FUND_BALANCE_CORRECTION_WITNESS_KEY || key === process.env.FUND_BALANCE_NOTICE_WITNESS_KEY) {
    throw new ServiceUnavailableException(unavailable);
  }
  return key;
}

function isOperatingSettlement(reviewed: Prisma.JsonObject): boolean {
  const contractKind = reviewed.contractKind;
  const frozen = reviewed.confirmedContractSource;
  if (!frozen || typeof frozen !== "object" || Array.isArray(frozen)) return false;
  if (contractKind === "upward" || contractKind === "outside_fact") return true;
  if (contractKind !== "downstream") return false;
  const contractTypeKey = (frozen as Prisma.JsonObject).contractTypeKey;
  return (
    typeof contractTypeKey === "string" &&
    isDownstreamSettlementCostType(contractTypeKey)
  );
}

function isPermissionDeniedError(error: unknown): boolean {
  if (
    error instanceof BadRequestException ||
    error instanceof ConflictException ||
    error instanceof ForbiddenException ||
    error instanceof NotFoundException
  ) {
    return false;
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010" && error.meta?.code === "42501") {
    return true;
  }
  if (
    error instanceof Prisma.PrismaClientUnknownRequestError ||
    error instanceof Prisma.PrismaClientKnownRequestError ||
    error instanceof Error
  ) {
    return /\bpermission denied\b|\b42501\b/i.test(error.message);
  }
  return false;
}

function assertValidSignedSettlementAmount(amount: Prisma.Decimal) {
  if (amount.isZero()) {
    throw new BadRequestException("本期金额不能为 0，请填写至少 0.01 元（负数冲减请至少填写 -0.01 元）");
  }
  if (amount.abs().lt("0.01")) {
    throw new BadRequestException("本期金额绝对值不能小于 0.01 元（不足 1 分无法登记或冲减）");
  }
}

function normalizeAmount(value: string | undefined) {
  if (!value?.trim()) return null;
  try {
    const normalized = normalizeBusinessAmount(value, { allowNegative: true });
    return normalized === null ? null : new Prisma.Decimal(normalized);
  } catch {
    throw new BadRequestException("本期金额格式不正确，最多支持四位小数");
  }
}

function normalizeNonNegativeAmount(value: string | null | undefined, label: string): Prisma.Decimal | null {
  if (value === undefined || value === null || !value.trim()) return null;
  let normalized: string | null;
  try {
    normalized = normalizeBusinessAmount(value, { allowNegative: false });
  } catch {
    throw new BadRequestException(`${label}格式不正确，仅支持非负数且最多四位小数`);
  }
  if (normalized === null) return null;
  const parsed = new Prisma.Decimal(normalized);
  if (parsed.isNegative()) {
    throw new BadRequestException(`${label}不能为负数`);
  }
  return parsed;
}

function normalizeAccountingInput(
  input: SaveSignedSettlementInput,
  normalizedAmount: Prisma.Decimal | null
) {
  const rawCategory = input.settlementCategory;
  let settlementCategory: SignedSettlementCategory | null = null;
  if (rawCategory !== undefined && rawCategory !== null && String(rawCategory).trim() !== "") {
    if (!signedSettlementCategories.includes(rawCategory)) {
      throw new BadRequestException("结算分类只能是进度结算或最终结算");
    }
    settlementCategory = rawCategory;
  }

  const gross = normalizeNonNegativeAmount(input.grossAmountYuan, "送审/扣前金额");
  const deduction = normalizeNonNegativeAmount(input.deductionAmountYuan, "扣款金额") ?? new Prisma.Decimal(0);
  const retention = normalizeNonNegativeAmount(input.retentionWithheldYuan, "质保金扣留金额") ?? new Prisma.Decimal(0);
  const rawNote = input.accountingNote;
  const accountingNote = typeof rawNote === "string" && rawNote.trim().length > 0 ? rawNote.trim() : null;
  if (accountingNote !== null && accountingNote.length > 1000) {
    throw new BadRequestException("核算备注不能超过1000个字符");
  }

  if (gross !== null && gross.lt(deduction)) {
    throw new BadRequestException("扣款金额不能大于送审/扣前金额");
  }
  if (gross !== null && normalizedAmount !== null && !gross.minus(deduction).equals(normalizedAmount)) {
    throw new BadRequestException("扣前金额减去扣款金额必须等于本期审定净额");
  }
  if (
    normalizedAmount !== null &&
    normalizedAmount.lte(0) &&
    (!deduction.isZero() || !retention.isZero() || gross !== null)
  ) {
    throw new BadRequestException("负向冲减结算不能填写扣前金额、扣款或质保金扣留");
  }
  if (input.contractKind === "upward" && !retention.isZero()) {
    throw new BadRequestException("对上合同结算不能扣留质保金");
  }
  if (normalizedAmount !== null && normalizedAmount.gte(0) && retention.gt(normalizedAmount)) {
    throw new BadRequestException("质保金扣留金额不能大于本期审定金额");
  }

  return {
    settlementCategory,
    grossAmountYuan: gross?.toFixed(4) ?? null,
    deductionAmountYuan: deduction.toFixed(4),
    retentionWithheldYuan: retention.toFixed(4),
    accountingNote
  };
}

function formatOptionalDecimal4(value: Prisma.Decimal | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return new Prisma.Decimal(value.toString()).toFixed(4);
}

function formatDecimal4OrZero(value: Prisma.Decimal | string | null | undefined): string {
  if (value === null || value === undefined) return "0.0000";
  return new Prisma.Decimal(value.toString()).toFixed(4);
}

function computeWithdrawnPayableYuan(row: {
  amountYuan: Prisma.Decimal | string | null;
  retentionWithheldYuan?: Prisma.Decimal | string | null;
  retentionReleasedYuan?: Prisma.Decimal | string | null;
  payableAmountYuan?: Prisma.Decimal | string | null;
}): string | null {
  if (row.payableAmountYuan !== null && row.payableAmountYuan !== undefined) {
    return new Prisma.Decimal(row.payableAmountYuan.toString()).toFixed(4);
  }
  if (row.amountYuan === null || row.amountYuan === undefined) return null;
  const amount = new Prisma.Decimal(row.amountYuan.toString());
  const withheld = new Prisma.Decimal(row.retentionWithheldYuan?.toString() ?? "0");
  const released = new Prisma.Decimal(row.retentionReleasedYuan?.toString() ?? "0");
  return amount.minus(withheld).plus(released).toFixed(4);
}
