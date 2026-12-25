import { GENERAL_PROCUREMENT_REQUEST_ENTRY_DEFINITION } from "./general-procurement-entry.definition";
import { generalRequestEstimateText, generalRequestLineSummary } from "./general-procurement-request-facts";
import { GeneralProcurementRequestNotificationService } from "./general-procurement-request-notification.service";
import { AuthService } from "../auth/auth.service";
import { snapshotApprovalSignature, withApprovalIdentity } from "../approval/approval-signature-snapshot";
import { confirmApprovalSelfReview } from "../approval/approval-self-review";
import { activeApprovalNodeIndexes, isParallelApprovalRound, isSerialApprovalRound } from "../approval/parallel-approval-protocol";
import { formatApprovalNodeName } from "../approval/pending-handler-display";
import {
  assertCanWithdrawApprovalInstanceBeforeFirstApproval,
  canWithdrawBeforeFirstApprovalFromLoaded
} from "../approval/approval-withdrawal-guard";
import { generalRequestActor, generalRequestCanRead, generalRequestDutyIdentity } from "./general-procurement-request-access";
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { Prisma, type GeneralProcurement } from "@prisma/client";
import { createHash } from "node:crypto";
import { GENERAL_PROCUREMENT_CATEGORIES, GENERAL_PROCUREMENT_STATUS_LABELS, normalizeBusinessAmount, normalizeBusinessQuantity, type GeneralProcurementCategory, type GeneralProcurementRequestLine } from "@jiangkong/shared-domain";
import { PrismaService } from "../database/prisma.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { BusinessNumberingService } from "../business-number/business-numbering.service";
import { AuditService } from "../audit/audit.service";
import { FileService } from "../file/file.service";
import { lockMasterDataRow } from "../master-data/master-data-lifecycle";
import {
  loadGeneralProcurementLinkedClaims,
  loadProcurementInvoiceAttachmentsForClaims
} from "../expense-claim/expense-claim-procurement-links";
import type { CreateGeneralProcurementDto, GeneralProcurementDraftDto, ReviewGeneralProcurementDto } from "./general-procurement.dto";

export interface ProcurementCloseAttachmentReadModel {
  id: string;
  fileId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: string;
  uploadedByUserId: string;
  uploadedByName: string;
  createdAt: string;
}

export async function loadGeneralProcurementCloseAttachments(
  tx: Prisma.TransactionClient,
  procurementId: string
): Promise<ProcurementCloseAttachmentReadModel[]> {
  const client = tx as unknown as {
    generalProcurementCloseAttachment?: {
      findMany?: (args: {
        where: { procurementId: string };
        orderBy: Array<{ sortOrder?: "asc" | "desc"; createdAt?: "asc" | "desc" }>;
      }) => Promise<
        Array<{
          id: string;
          fileId: string;
          uploadedByUserId: string;
          createdAt: Date;
        }>
      >;
    };
  };
  if (typeof client.generalProcurementCloseAttachment?.findMany !== "function") {
    return [];
  }
  const rows = await client.generalProcurementCloseAttachment.findMany({
    where: { procurementId },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }]
  });
  if (!rows.length) return [];
  const fileIds = [...new Set(rows.map((item) => item.fileId))];
  const uploaderIds = [...new Set(rows.map((item) => item.uploadedByUserId))];
  const [files, users] = await Promise.all([
    typeof tx.fileObject?.findMany === "function"
      ? tx.fileObject.findMany({
          where: { id: { in: fileIds } },
          select: { id: true, originalName: true, mimeType: true, sizeBytes: true }
        })
      : Promise.resolve([]),
    typeof tx.user?.findMany === "function"
      ? tx.user.findMany({
          where: { id: { in: uploaderIds } },
          select: { id: true, name: true }
        })
      : Promise.resolve([])
  ]);
  const fileById = new Map(files.map((item) => [item.id, item]));
  const userNameById = new Map(users.map((item) => [item.id, item.name]));
  return rows.flatMap((row) => {
    const file = fileById.get(row.fileId);
    if (!file) return [];
    return [{
      id: row.id,
      fileId: row.fileId,
      originalName: file.originalName,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes.toString(),
      uploadedByUserId: row.uploadedByUserId,
      uploadedByName: userNameById.get(row.uploadedByUserId) ?? "经办人",
      createdAt: row.createdAt.toISOString()
    }];
  });
}

@Injectable()
export class GeneralProcurementRequestService {
  constructor(private readonly prisma: PrismaService, private readonly visibility: ProjectVisibilityService,
    private readonly numbering: BusinessNumberingService, private readonly audit: AuditService, private readonly auth: AuthService, private readonly notifications: GeneralProcurementRequestNotificationService,
    @Optional() private readonly files?: FileService) {}

  private payload(input: GeneralProcurementDraftDto) {
    if (!input.scope || !["project", "company_daily"].includes(input.scope)) throw new BadRequestException("请选择项目采购或公司日常采购");
    if (input.scope === "project" && !input.projectId?.trim()) throw new BadRequestException("请选择所属项目");
    if (input.scope === "company_daily" && input.projectId != null) throw new BadRequestException("公司日常采购不应选择项目");
    if (!Array.isArray(input.lines) || !input.lines.length) throw new BadRequestException("请至少填写一项采购名称");
    const seen = new Set<string>();
    const lines: GeneralProcurementRequestLine[] = input.lines.map((line, index) => {
      if (!line.name?.trim()) throw new BadRequestException(`第${index + 1}行请填写采购名称`);
      const id = line.id.toLowerCase();
      if (seen.has(id)) throw new BadRequestException("采购清单存在重复行，请重新添加");
      seen.add(id);
      const decimal = (value: string | null | undefined, label: string, quantity = false) => {
        try { return quantity ? normalizeBusinessQuantity(value?.trim() || null) : normalizeBusinessAmount(value?.trim() || null); }
        catch (error) { throw new BadRequestException(`第${index + 1}行${label}：${error instanceof Error ? error.message : "请填写有效数值"}`); }
      };
      const date = line.requiredOn?.trim() || null;
      if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)) throw new BadRequestException(`第${index + 1}行到位日期无效`);
      return { id, name: line.name.trim(), specification: line.specification?.trim() || null, unit: line.unit?.trim() || null,
        quantity: decimal(line.quantity, "数量", true), unitPrice: decimal(line.unitPrice, "预计单价"), estimatedAmount: decimal(line.estimatedAmount, "预计总价"),
        requiredOn: date, note: line.note?.trim() || null };
    });
    if (input.requestedAmountCents != null) throw new BadRequestException("新申请请填写整单预计金额（元），不能使用历史申请金额字段");
    let estimatedAmount: string | null;
    try { estimatedAmount = normalizeBusinessAmount(input.estimatedAmount?.trim() || null); generalRequestLineSummary(lines); }
    catch (error) { throw new BadRequestException(`预计金额：${error instanceof Error ? error.message : "请填写有效数值"}`); }
    return { requestProtocolVersion: 2, scope: input.scope, projectId: input.scope === "project" ? input.projectId! : null,
      companyEntityId: input.companyEntityId ?? null, category: input.category, reason: input.reason?.trim() || "", requestedAmountCents: null, estimatedAmount,
      lines: lines as unknown as Prisma.InputJsonValue };
  }

  private async validateScope(tx: Prisma.TransactionClient, actorUserId: string, data: ReturnType<GeneralProcurementRequestService["payload"]>) {
    const actor = await tx.user.findUnique({ where: { id: actorUserId }, select: { id: true, name: true, isActive: true } });
    if (!actor?.isActive) throw new ForbiddenException("当前账号不存在或已停用");
    if (data.projectId) {
      await lockMasterDataRow(tx, "Project", data.projectId);
      const projects = await this.visibility.visibleRequestedProjectIdsInTransaction(tx, actorUserId, [data.projectId]);
      if (!projects.includes(data.projectId)) throw new ForbiddenException("当前账号无权为该项目申请采购");
    }
    let companyNameSnapshot: string | null = null;
    if (data.companyEntityId) {
      await lockMasterDataRow(tx, "CompanyEntity", data.companyEntityId);
      const company = await tx.companyEntity.findFirst({ where: { id: data.companyEntityId, isActive: true } });
      if (!company) throw new BadRequestException("费用承担公司不存在或已停用");
      companyNameSnapshot = company.name;
    }
    return { actor, companyNameSnapshot };
  }

  async create(actorUserId: string, input: CreateGeneralProcurementDto) {
    const data = this.payload(input);
    const fingerprint = createHash("sha256").update(JSON.stringify([actorUserId, data], (_key, value) => typeof value === "bigint" ? value.toString() : value)).digest("hex");
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`general-request:${input.requestKey}`}, 0))::text AS "lockResult"`);
      const { actor, companyNameSnapshot } = await this.validateScope(tx, actorUserId, data);
      const deleted = await tx.auditLog.findFirst({ where: { action: "general_procurement.draft.delete", metadata: { path: ["requestKey"], equals: input.requestKey } } });
      if (deleted) throw new ConflictException("此草稿已删除，请重新发起申请");
      const existing = await tx.generalProcurement.findUnique({ where: { requestKey: input.requestKey } });
      if (existing) {
        if (existing.applicantUserId !== actorUserId || existing.creationFingerprint !== fingerprint) throw new ConflictException("重复提交内容不一致，请刷新后核对");
        return { id: existing.id, code: existing.code, revision: existing.revision };
      }
      const row = await tx.generalProcurement.create({ data: { ...data, companyNameSnapshot, requestKey: input.requestKey,
        creationFingerprint: fingerprint, code: await this.numbering.allocateDaily(tx, "ZHCG"), applicantUserId: actor.id, applicantNameSnapshot: actor.name } });
      await this.audit.record(tx, { actorUserId, action: "general_procurement.create", businessType: "general_procurement", businessId: row.id, metadata: { code: row.code, requestProtocolVersion: 2 } });
      return { id: row.id, code: row.code, revision: row.revision };
    });
  }



  async deleteUnsubmittedDraft(id: string, actorUserId: string, revision: number) {
    return this.prisma.$transaction(async tx => {
      const source = await tx.generalProcurement.findUnique({ where: { id } });
      if (!source) throw new NotFoundException("采购草稿不存在或已删除");
      await tx.$queryRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`general-request:${source.requestKey}`}, 0))::text AS "lockResult"`);
      const row = await this.lock(tx, id, revision);
      await generalRequestActor(tx, this.visibility, actorUserId, row.projectId);
      if (row.applicantUserId !== actorUserId) throw new ForbiddenException("只有申请人可以删除采购草稿");
      if (row.status !== "draft" || row.approvalInstanceId || !Array.isArray(row.submissions) || row.submissions.length) throw new ConflictException("只能删除从未提交审批的采购草稿");
      const [result] = await tx.$queryRaw<Array<{ deleted: boolean }>>(Prisma.sql`SELECT public.jg_delete_unsubmitted_general_procurement(${id}, ${actorUserId}, ${revision}::integer) AS deleted`);
      if (!result?.deleted) throw new ConflictException("只能删除从未提交审批的采购草稿，请刷新后核对状态");
      return { id, deleted: true };
    });
  }

  async updateDraft(id: string, actorUserId: string, input: GeneralProcurementDraftDto & { revision: number }) {
    const data = this.payload(input);
    return this.prisma.$transaction(async tx => {
      const row = await this.lock(tx, id, input.revision);
      if (row.applicantUserId !== actorUserId) throw new ForbiddenException("只有申请人可以修改采购申请");
      if (!["draft", "returned"].includes(row.status)) throw new ConflictException("申请已提交，不可修改");
      const { companyNameSnapshot } = await this.validateScope(tx, actorUserId, data);
      const updated = await tx.generalProcurement.update({ where: { id }, data: { ...data, companyNameSnapshot, revision: { increment: 1 } } });
      await this.audit.record(tx, { actorUserId, action: "general_procurement.update", businessType: "general_procurement", businessId: id, metadata: { revision: updated.revision } });
      return { id, status: updated.status, revision: updated.revision };
    });
  }

  private async lock(tx: Prisma.TransactionClient, id: string, revision: number) {
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "GeneralProcurement" WHERE "id" = ${id} FOR UPDATE`);
    const row = await tx.generalProcurement.findUnique({ where: { id } });
    if (!row || row.requestProtocolVersion !== 2) throw new ConflictException("采购申请已变化，请刷新页面");
    if (row.revision !== revision) throw new ConflictException("申请已被更新，请刷新页面后重试");
    return row;
  }


  private async clearCurrentRoundSignatures(tx: Prisma.TransactionClient, roundId: string) {
    await tx.approvalActionLog.updateMany({ where: { approvalInstanceId: roundId, action: "approve" }, data: {
      signatureFileIdSnapshot: null, signatureSha256Snapshot: null, signatureVersionIdSnapshot: null } });
  }
  async withdraw(id: string, actorUserId: string, input: { revision: number; reason?: string }) {
    return this.prisma.$transaction(async tx => {
      const row = await this.lock(tx, id, input.revision);
      await generalRequestActor(tx, this.visibility, actorUserId, row.projectId);
      if (row.applicantUserId !== actorUserId) throw new ForbiddenException("只有申请人可以撤回采购申请");
      if (row.status !== "approval_pending" || !row.approvalInstanceId) throw new ConflictException("当前申请不可撤回");
      const round = await tx.approvalInstance.findUniqueOrThrow({ where: { id: row.approvalInstanceId } });
      if (round.status !== "in_progress" || (!isParallelApprovalRound(round.frozenNodes) && !isSerialApprovalRound(round.frozenNodes))) throw new ConflictException("审批状态已变化，请刷新页面");
      await assertCanWithdrawApprovalInstanceBeforeFirstApproval(tx, round);
      const withdrawReason = input.reason?.trim() || "申请人主动撤回";
      const nodes = (round.frozenNodes as Array<Record<string, unknown>>).map(node => ({ ...node, approvedRoleKeys: [] }));
      await tx.approvalInstance.update({ where: { id: round.id }, data: { status: "withdrawn", frozenNodes: nodes as Prisma.InputJsonValue, currentNodeIndex: 0 } });
      await this.clearCurrentRoundSignatures(tx, round.id);
      await tx.approvalActionLog.create({ data: { approvalInstanceId: round.id, action: "withdraw", actorUserId, comment: withdrawReason } });
      const updated = await tx.generalProcurement.update({ where: { id }, data: { status: "draft", revision: { increment: 1 } } });
      await this.audit.record(tx, { actorUserId, action: "general_procurement.withdraw", businessType: "general_procurement", businessId: id, metadata: { reason: withdrawReason, revision: updated.revision } });
      return { id, status: updated.status, revision: updated.revision };
    });
  }

  async submit(id: string, actorUserId: string, revision: number) {
    const result = await this.prisma.$transaction(async tx => {
      const row = await this.lock(tx, id, revision);
      if (row.applicantUserId !== actorUserId) throw new ForbiddenException("只有申请人可以提交采购申请");
      if (!["draft", "returned"].includes(row.status)) throw new ConflictException("当前申请不能提交，请刷新页面");
      const input = { ...row, requestProtocolVersion: 2 as const, category: row.category as GeneralProcurementCategory, scope: row.scope as "project" | "company_daily", requestedAmountCents: null, estimatedAmount: generalRequestEstimateText(row.estimatedAmount),
        lines: row.lines as unknown as GeneralProcurementRequestLine[] };
      const data = this.payload(input);
      const { companyNameSnapshot } = await this.validateScope(tx, actorUserId, data);
      const nodes = [
        ...(row.scope === "project" ? [{ name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" }] : []),
        { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" }
      ];
      const round = await tx.approvalInstance.create({ data: { businessType: "general_procurement", flowType: "general_procurement.approve", businessId: id,
        applicantUserId: actorUserId, status: "in_progress", currentNodeIndex: 0, frozenNodes: nodes } });
      const snapshot = { approvalInstanceId: round.id, submittedAt: new Date().toISOString(),
        ...data, companyNameSnapshot, definitionSnapshot: GENERAL_PROCUREMENT_REQUEST_ENTRY_DEFINITION, lineSummary: generalRequestLineSummary(input.lines), requestedAmountCents: null };
      const updated = await tx.generalProcurement.update({ where: { id }, data: { status: "approval_pending", revision: { increment: 1 }, approvalInstanceId: round.id,
        companyNameSnapshot, submissions: [...(Array.isArray(row.submissions) ? row.submissions : []), snapshot] as unknown as Prisma.InputJsonValue } });
      await tx.approvalActionLog.create({ data: { approvalInstanceId: round.id, action: "submit", actorUserId,
        metadata: { requestProtocolVersion: 2, revision: updated.revision } } });
      await this.audit.record(tx, { actorUserId, action: "general_procurement.submit", businessType: "general_procurement", businessId: id,
        metadata: { approvalInstanceId: round.id, revision: updated.revision } });
      const finalRound = await tx.approvalInstance.findUniqueOrThrow({ where: { id: updated.approvalInstanceId! } });
      await this.notifications.queueInTransaction(tx, updated, finalRound);
      return { id, status: updated.status, revision: updated.revision };
    });
    await this.notifications.dispatchQueued().catch(() => undefined);
    return result;
  }

  async review(id: string, actorUserId: string, input: ReviewGeneralProcurementDto) {
    const result = await this.prisma.$transaction(async tx => {
      const row = await this.lock(tx, id, input.revision);
      if (row.status !== "approval_pending" || !row.approvalInstanceId) throw new ConflictException("当前申请不在审批中，请刷新页面");
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ApprovalInstance" WHERE "id" = ${row.approvalInstanceId} FOR UPDATE`);
      const round = await tx.approvalInstance.findUnique({ where: { id: row.approvalInstanceId } });
      if (!round || round.status !== "in_progress" || round.businessId !== row.id || round.businessType !== "general_procurement" ||
          (!isParallelApprovalRound(round.frozenNodes) && !isSerialApprovalRound(round.frozenNodes))) throw new ConflictException("审批状态已变化，请刷新页面");
      const parallel = isParallelApprovalRound(round.frozenNodes);
      const activeIndexes = activeApprovalNodeIndexes(round.frozenNodes, round.currentNodeIndex);
      const index = parallel ? input.expectedNodeIndex : (input.expectedNodeIndex ?? round.currentNodeIndex);
      if (index === undefined || !activeIndexes.includes(index)) throw new ConflictException("审批职责已变化，请刷新页面后重新选择");
      const identity = await generalRequestDutyIdentity(tx, this.visibility, row, round, index, actorUserId, true, true);
      if (!identity) throw new ForbiddenException("当前账号不是此职责的有效审批人");
      const actor = await generalRequestActor(tx, this.visibility, actorUserId, row.projectId);
      const selfReview = await confirmApprovalSelfReview({ applicantUserId: row.applicantUserId, actorUserId,
        actorRoleKeys: [...actor.globalRoleKeys, ...actor.projectRoleKeys, identity.approvedRoleKey], approvedRoleKey: identity.approvedRoleKey,
        selfReviewReason: input.selfReviewReason, confirmationPassword: input.confirmationPassword,
        confirmPassword: password => this.auth.confirmPassword(actorUserId, password, tx) });
      const isReturnToPrevious = input.decision === "return_to_previous" || input.decision === "reject_previous";
      const isReturnToApplicant = input.decision === "return" || input.decision === "return_to_applicant";
      if (isReturnToPrevious) {
        if (parallel) throw new BadRequestException("并联审批只能退回原申请人修改");
        if (index === 0) throw new BadRequestException("当前已经是第一个审批节点，不能退回上一节点");
        if (!input.comment?.trim()) throw new BadRequestException("退回上一节点时请写明原因");
        const previousNodeIndex = index - 1;
        const nodes = (round.frozenNodes as Array<Record<string, unknown>>).map((n, idx) =>
          idx === previousNodeIndex || idx === index ? { ...n, approvedRoleKeys: [] } : n
        );
        await tx.approvalActionLog.create({
          data: {
            approvalInstanceId: round.id,
            action: "return_to_previous",
            actorUserId,
            approvedRoleKey: identity.approvedRoleKey,
            representedUserId: identity.representedUserId,
            comment: input.comment.trim(),
            metadata: {
              nodeIndex: index,
              returnToNodeIndex: previousNodeIndex,
              nodeName: String(nodes[index].name),
              ...(identity.delegationId ? { delegationId: identity.delegationId } : {}),
              ...selfReview.metadata
            }
          }
        });
        await tx.approvalInstance.update({
          where: { id: round.id },
          data: {
            frozenNodes: nodes as Prisma.InputJsonValue,
            currentNodeIndex: previousNodeIndex,
            status: "in_progress"
          }
        });
        const updated = await tx.generalProcurement.update({
          where: { id },
          data: { status: "approval_pending", revision: { increment: 1 } }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "general_procurement.return_to_previous",
          businessType: "general_procurement",
          businessId: id,
          metadata: { approvalInstanceId: round.id, fromNodeIndex: index, toNodeIndex: previousNodeIndex, revision: updated.revision }
        });
        const finalRound = await tx.approvalInstance.findUniqueOrThrow({ where: { id: updated.approvalInstanceId! } });
        await this.notifications.queueInTransaction(tx, updated, finalRound);
        return { id, status: updated.status, revision: updated.revision };
      }
      if (isReturnToApplicant && !input.comment?.trim()) throw new BadRequestException("退回时请写明需要补充或修改的内容");
      const signature = input.decision === "approve" ? await snapshotApprovalSignature(tx, actorUserId, { required: true }) : null;
      const nodes = [...(round.frozenNodes as Array<Record<string, unknown>>)];
      const node = nodes[index];
      if (input.decision === "approve") nodes[index] = { ...node, approvedRoleKeys: [identity.approvedRoleKey] };
      if (isReturnToApplicant) {
        for (let i = 0; i < nodes.length; i++) nodes[i] = { ...nodes[i], approvedRoleKeys: [] };
        await this.clearCurrentRoundSignatures(tx, round.id);
      }
      const remaining = parallel
        ? activeApprovalNodeIndexes(nodes, 0)
        : input.decision === "approve" && index + 1 < nodes.length ? [index + 1] : [];
      const completed = input.decision === "approve" && remaining.length === 0;
      await tx.approvalActionLog.create({ data: await withApprovalIdentity(tx, { approvalInstanceId: round.id,
        action: isReturnToApplicant ? "return_to_applicant" : "approve", actorUserId, approvedRoleKey: identity.approvedRoleKey,
        representedUserId: identity.representedUserId, comment: input.comment?.trim() || null,
        ...(signature ? { signatureFileIdSnapshot: signature.fileId, signatureSha256Snapshot: signature.sha256, signatureVersionIdSnapshot: signature.versionId } : {}),
        metadata: { nodeIndex: index, nodeName: String(node.name), ...(identity.delegationId ? { delegationId: identity.delegationId } : {}), ...selfReview.metadata }
      }, signature) });
      await tx.approvalInstance.update({ where: { id: round.id }, data: { frozenNodes: nodes as Prisma.InputJsonValue,
        currentNodeIndex: remaining[0] ?? nodes.length, status: isReturnToApplicant ? "returned" : completed ? "approved" : "in_progress" } });
      const updated = await tx.generalProcurement.update({ where: { id }, data: { status: isReturnToApplicant ? "returned" : completed ? "approved_pending_procurement" : "approval_pending", revision: { increment: 1 } } });
      await this.audit.record(tx, { actorUserId, action: `general_procurement.${isReturnToApplicant ? "return" : "approve"}`, businessType: "general_procurement", businessId: id,
        metadata: { approvalInstanceId: round.id, nodeIndex: index, completed, revision: updated.revision } });
      const finalRound = await tx.approvalInstance.findUniqueOrThrow({ where: { id: updated.approvalInstanceId! } });
      await this.notifications.queueInTransaction(tx, updated, finalRound);
      return { id, status: updated.status, revision: updated.revision };
    });
    await this.notifications.dispatchQueued().catch(() => undefined);
    return result;
  }

  async close(id: string, actorUserId: string, input: { revision: number; reason?: string; closeAttachmentFileIds?: string[] }) {
    const reason = input.reason?.trim() || null;
    const closeAttachmentFileIds = [
      ...new Set(
        (input.closeAttachmentFileIds ?? [])
          .map((item) => item?.trim())
          .filter((item): item is string => Boolean(item))
      )
    ];
    if (closeAttachmentFileIds.length > 10) {
      throw new BadRequestException("单次完成最多上传十份附件");
    }
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "GeneralProcurement" WHERE "id" = ${id} FOR UPDATE`);
      const row = await tx.generalProcurement.findUnique({ where: { id } });
      if (!row || ![1, 2].includes(row.requestProtocolVersion)) {
        throw new NotFoundException("采购申请不存在或当前账号无权查看");
      }
      const actor = await generalRequestActor(tx, this.visibility, actorUserId, row.projectId);
      const isAllowed =
        row.applicantUserId === actorUserId ||
        actor.globalRoleKeys.some(role => ["comprehensive_director", "comprehensive_staff"].includes(role)) ||
        actor.projectRoleKeys.some(role => ["comprehensive_director", "comprehensive_staff", "project_manager"].includes(role));
      if (!isAllowed) {
        throw new ForbiddenException("只有综合部（综合主管/综合员）、原申请发起人或项目经理可以标记综合采购完成");
      }
      if (row.status === "closed") {
        const closeAttachments = await loadGeneralProcurementCloseAttachments(tx, row.id);
        return {
          id: row.id,
          status: "closed",
          revision: row.revision,
          closedAt: row.closedAt,
          closeNote: row.closeNote ?? null,
          closeAttachments
        };
      }
      if (row.revision !== input.revision) {
        throw new ConflictException("申请已被更新，请刷新页面后重试");
      }
      const expectedStatus = row.requestProtocolVersion === 2 ? "approved_pending_procurement" : "archived";
      if (row.status !== expectedStatus) {
        throw new ConflictException(
          row.requestProtocolVersion === 2
            ? "只有审批通过并待采购办理的综合采购申请可以标记完成"
            : "只有待付款/报销的综合采购申请可以标记完成"
        );
      }
      const [pendingDirectClaims, pendingLinkedClaims] = await Promise.all([
        typeof tx.expenseClaim?.count === "function"
          ? tx.expenseClaim.count({ where: { generalProcurementId: row.id, status: "approval_pending" } })
          : Promise.resolve(0),
        typeof tx.expenseClaimProcurementLink?.count === "function"
          ? tx.expenseClaimProcurementLink.count({
              where: {
                generalProcurementId: row.id,
                isActive: true,
                expenseClaim: { status: "approval_pending" }
              }
            })
          : Promise.resolve(0)
      ]);
      if (pendingDirectClaims + pendingLinkedClaims > 0) {
        throw new ConflictException("当前仍有审批中的关联付款或报销，请待审批完成后再标记完成");
      }
      for (const fileId of closeAttachmentFileIds) {
        const file = this.files
          ? await this.files.assertFileHasNoBusinessBinding(
              tx,
              fileId,
              undefined,
              row.projectId
                ? {
                    procurementId: row.id,
                    projectId: row.projectId,
                    actorUserId,
                    revision: row.revision
                  }
                : undefined
            )
          : await tx.fileObject.findUnique({ where: { id: fileId } });
        if (!file) {
          throw new NotFoundException("上传的完成附件不存在或已失效");
        }
        if (file.uploadedByUserId !== actorUserId) {
          throw new ForbiddenException("请使用本人上传的完成附件");
        }
      }
      const now = new Date();
      const updated = await tx.generalProcurement.update({
        where: { id: row.id },
        data: { status: "closed", closedAt: now, closedByUserId: actorUserId, closeNote: reason, revision: { increment: 1 } }
      });
      if (
        closeAttachmentFileIds.length > 0 &&
        typeof (tx as unknown as { generalProcurementCloseAttachment?: { createMany?: unknown } }).generalProcurementCloseAttachment?.createMany === "function"
      ) {
        await tx.generalProcurementCloseAttachment.createMany({
          data: closeAttachmentFileIds.map((fileId, index) => ({
            procurementId: row.id,
            fileId,
            uploadedByUserId: actorUserId,
            sortOrder: index + 1
          }))
        });
      }
      const closeAttachments = await loadGeneralProcurementCloseAttachments(tx, row.id);
      await this.audit.record(tx, {
        actorUserId,
        action: "general_procurement.close",
        businessType: "general_procurement",
        businessId: row.id,
        metadata: { code: row.code, reason, closeAttachmentFileIds, revision: updated.revision }
      });
      return {
        id: updated.id,
        status: updated.status,
        revision: updated.revision,
        closedAt: updated.closedAt,
        closeNote: updated.closeNote ?? reason,
        closeAttachments
      };
    });
  }

  async detail(source: GeneralProcurement, actorUserId: string) {
    return this.prisma.$transaction(async tx => {
      const row = await tx.generalProcurement.findUniqueOrThrow({ where: { id: source.id } });
      const actor = await generalRequestActor(tx, this.visibility, actorUserId, row.projectId);
      const allRounds = await tx.approvalInstance.findMany({
        where: { businessType: "general_procurement", businessId: row.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }]
      });
      const round = row.approvalInstanceId
        ? allRounds.find(item => item.id === row.approvalInstanceId) ??
          await tx.approvalInstance.findUnique({ where: { id: row.approvalInstanceId } })
        : null;
      const rounds = round && !allRounds.some(item => item.id === round.id) ? [...allRounds, round] : allRounds;
      const reviewDuties: Array<{ nodeIndex: number; name: string }> = [];
      if (row.status === "approval_pending" && round?.status === "in_progress") {
        for (const index of activeApprovalNodeIndexes(round.frozenNodes, round.currentNodeIndex)) {
          if (await generalRequestDutyIdentity(tx, this.visibility, row, round, index, actorUserId))
            reviewDuties.push({ nodeIndex: index, name: String((round.frozenNodes as Array<Record<string, unknown>>)[index].name) });
        }
      }
      if (!generalRequestCanRead(row, actor) && !reviewDuties.length) throw new ForbiddenException("当前账号无权查看该采购申请");
      const actions = rounds.length
        ? await tx.approvalActionLog.findMany({
            where: { approvalInstanceId: { in: rounds.map(item => item.id) } },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }]
          })
        : [];
      const userIds = [
        ...new Set([
          ...actions.map(action => action.actorUserId),
          ...(row.closedByUserId ? [row.closedByUserId] : [])
        ])
      ];
      const actionUsers = userIds.length
        ? await tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })
        : [];
      const userNameById = new Map(actionUsers.map(user => [user.id, user.name]));
      const project = row.projectId ? await tx.project.findUnique({ where: { id: row.projectId }, select: { name: true } }) : null;
      const [{ claims: linkedClaims }, activeBatch, closeAttachments] = await Promise.all([
        loadGeneralProcurementLinkedClaims(tx, row.id),
        typeof tx.actualPurchaseBatch?.findFirst === "function"
          ? tx.actualPurchaseBatch.findFirst({
              where: { kind: "general", procurementId: row.id, status: { not: "voided" } },
              select: { id: true }
            })
          : Promise.resolve(null),
        loadGeneralProcurementCloseAttachments(tx, row.id)
      ]);
      const visibleLinkedClaims = linkedClaims.filter(
        claim => claim.status !== "draft" || claim.handledByUserId === actorUserId
      );
      const invoiceAttachments = await loadProcurementInvoiceAttachmentsForClaims(
        tx,
        visibleLinkedClaims.map((claim) => ({ id: claim.id, code: claim.code, status: claim.status }))
      );
      const nonTerminalLinkedClaims = linkedClaims.filter(
        claim => !["rejected", "voided", "withdrawn", "abandoned"].includes(claim.status)
      );
      const visibleNonTerminalLinkedClaims = visibleLinkedClaims.filter(
        claim => !["rejected", "voided", "withdrawn", "abandoned"].includes(claim.status)
      );
      // 金额占用汇总严格排除草稿（含退回/撤回重开的草稿），避免再次发起付款时重复累计
      const activeLinkedClaims = nonTerminalLinkedClaims.filter(
        claim => claim.status !== "draft"
      );
      // 草稿汇总仅计入当前登录人本人经办的草稿，隔离他人草稿
      const draftLinkedClaims = visibleNonTerminalLinkedClaims.filter(
        claim => claim.status === "draft"
      );
      const singleLinkedClaims = activeLinkedClaims.filter(
        claim => claim.linkedProcurementCount <= 1
      );
      const totalRequestedAmountCents = singleLinkedClaims.reduce(
        (sum, claim) => sum + claim.requestedAmountCents,
        0n
      );
      const totalPaidAmountCents = singleLinkedClaims.reduce(
        (sum, claim) => sum + claim.fundedAmountCents,
        0n
      );
      const hasPendingApprovalPayments = activeLinkedClaims.some(
        claim => claim.status === "approval_pending"
      );
      const visibleReimbursementClaims = visibleNonTerminalLinkedClaims.filter(
        claim => claim.viaProcurementLink || claim.claimType === "reimbursement"
      );
      const nonDraftVisibleReimbursements = visibleReimbursementClaims.filter(
        claim => claim.status !== "draft"
      );
      const primaryPool = nonDraftVisibleReimbursements.length
        ? nonDraftVisibleReimbursements
        : visibleReimbursementClaims;
      const mergedReimbursementClaim =
        primaryPool.find(claim => claim.linkedProcurementCount > 1) ??
        primaryPool.find(claim => claim.viaProcurementLink) ??
        primaryPool[0] ??
        null;
      const canEdit = row.applicantUserId === actorUserId && ["draft", "returned"].includes(row.status);
      const isSuperAdmin = actor.globalRoleKeys.includes("super_admin");
      const hasSubmittedHistory = Boolean(row.approvalInstanceId) || (Array.isArray(row.submissions) && row.submissions.length > 0);
      const canAbandon =
        !nonTerminalLinkedClaims.length && !activeBatch && (
          ((row.status === "returned" || (row.status === "draft" && hasSubmittedHistory)) &&
            (row.applicantUserId === actorUserId || isSuperAdmin)) ||
          (isSuperAdmin && row.status === "draft" && row.applicantUserId !== actorUserId)
        );
      const isComprehensiveActor =
        actor.globalRoleKeys.some(role => ["comprehensive_director", "comprehensive_staff"].includes(role)) ||
        actor.projectRoleKeys.some(role => ["comprehensive_director", "comprehensive_staff"].includes(role));
      const canRequestPayment =
        row.status === "approved_pending_procurement" &&
        (row.applicantUserId === actorUserId || isComprehensiveActor);
      const advanceReimburseBlockedReason = row.status !== "approved_pending_procurement"
        ? "当前采购申请状态不可发起垫付报销"
        : activeBatch
          ? "已登记实际采购批次，请走对应批次报销"
          : null;
      const canAdvanceReimburse = advanceReimburseBlockedReason === null;
      const directClaims = activeLinkedClaims.filter(claim => claim.claimType === "incidental_expense");
      const reimbursementClaims = activeLinkedClaims.filter(claim => claim.claimType === "reimbursement");
      const draftDirectClaims = draftLinkedClaims.filter(claim => claim.claimType === "incidental_expense");
      const draftReimbursementClaims = draftLinkedClaims.filter(claim => claim.claimType === "reimbursement");
      const singleDirectClaims = directClaims.filter(claim => claim.linkedProcurementCount <= 1);
      const singleReimbursementClaims = reimbursementClaims.filter(claim => claim.linkedProcurementCount <= 1);
      const mergedReimbursementClaims = reimbursementClaims.filter(claim => claim.linkedProcurementCount > 1);
      const directPaymentRequestedAmountCents = singleDirectClaims.reduce((sum, claim) => sum + claim.requestedAmountCents, 0n);
      const directPaymentPaidAmountCents = singleDirectClaims.reduce((sum, claim) => sum + claim.fundedAmountCents, 0n);
      const reimbursementAmountCents = singleReimbursementClaims.reduce((sum, claim) => sum + claim.requestedAmountCents, 0n);
      const reimbursementPaidAmountCents = singleReimbursementClaims.reduce((sum, claim) => sum + claim.fundedAmountCents, 0n);
      const mergedReimbursementTotalAmountCents = mergedReimbursementClaims.reduce((sum, claim) => sum + claim.requestedAmountCents, 0n);
      const mergedReimbursementPaidAmountCents = mergedReimbursementClaims.reduce((sum, claim) => sum + claim.fundedAmountCents, 0n);
      const draftAmountCents = draftLinkedClaims
        .filter(claim => claim.linkedProcurementCount <= 1)
        .reduce((sum, claim) => sum + claim.requestedAmountCents, 0n);
      const totalOccupiedAmountCents = directPaymentRequestedAmountCents + reimbursementAmountCents;
      const lineSummary = generalRequestLineSummary(row.lines as unknown as GeneralProcurementRequestLine[]);
      const estimatedText = generalRequestEstimateText(row.estimatedAmount) ?? lineSummary.knownLineEstimatedSubtotal;
      let estimatedAmountCents: bigint | null = null;
      if (estimatedText && /^\d+(?:\.\d{1,6})?$/u.test(estimatedText.trim())) {
        const [yuanPart, rawFrac = ""] = estimatedText.trim().split(".");
        const padded = rawFrac.padEnd(3, "0");
        estimatedAmountCents = BigInt(yuanPart) * 100n + BigInt(padded.slice(0, 2)) + (Number(padded[2]) >= 5 ? 1n : 0n);
      }
      const remainingAmountCents =
        estimatedAmountCents !== null
          ? (estimatedAmountCents > totalOccupiedAmountCents ? estimatedAmountCents - totalOccupiedAmountCents : 0n)
          : null;
      const inProgressCount = activeLinkedClaims.filter(claim =>
        ["approval_pending", "approved_pending_payment", "partially_paid"].includes(claim.status)
      ).length;
      const settlementSummary = {
        estimatedAmountCents: estimatedAmountCents !== null ? estimatedAmountCents.toString() : null,
        remainingAmountCents: remainingAmountCents !== null ? remainingAmountCents.toString() : null,
        directPaymentCount: directClaims.length,
        directPaymentRequestedAmountCents: directPaymentRequestedAmountCents.toString(),
        directPaymentPaidAmountCents: directPaymentPaidAmountCents.toString(),
        reimbursementCount: reimbursementClaims.length,
        reimbursementAmountCents: reimbursementAmountCents.toString(),
        reimbursementPaidAmountCents: reimbursementPaidAmountCents.toString(),
        mergedReimbursementCount: mergedReimbursementClaims.length,
        mergedReimbursementTotalAmountCents: mergedReimbursementTotalAmountCents.toString(),
        mergedReimbursementPaidAmountCents: mergedReimbursementPaidAmountCents.toString(),
        totalOccupiedAmountCents: totalOccupiedAmountCents.toString(),
        overEstimated: estimatedAmountCents !== null && totalOccupiedAmountCents > estimatedAmountCents,
        inProgressCount,
        hasActiveDirectPayment: directClaims.length > 0,
        hasActiveReimbursement: reimbursementClaims.length > 0,
        draftPaymentCount: draftDirectClaims.length,
        draftReimbursementCount: draftReimbursementClaims.length,
        draftTotalCount: draftLinkedClaims.length,
        draftAmountCents: draftAmountCents.toString()
      };
      const nextStepLabel =
        row.status === "approved_pending_procurement"
          ? inProgressCount > 0
            ? `采购结算中（进行中 ${inProgressCount} 笔）`
            : activeLinkedClaims.length > 0
              ? "付款处理中"
              : "待采购"
          : row.status === "closed"
            ? inProgressCount > 0
              ? `已完成（待实付 ${inProgressCount} 笔）`
              : "已完成"
            : null;
      const nextStepNote =
        row.status === "approved_pending_procurement" && inProgressCount > 0
          ? "已有在途付款或报销办理中，可继续分批发起直接付款或垫付报销；买完后可标记采购完成（不影响已生成单据实付）。"
          : row.status === "approved_pending_procurement" && activeLinkedClaims.length > 0
            ? "当前关联付款/报销已完成办理，如无后续采购可标记采购完成。"
            : row.status === "closed" && inProgressCount > 0
              ? "采购已完成（不再新增付款或报销）；已生成的待付款单仍由出纳正常实付。"
              : null;
      const canClose =
        row.status === "approved_pending_procurement" &&
        !hasPendingApprovalPayments &&
        (row.applicantUserId === actorUserId ||
          isComprehensiveActor ||
          actor.projectRoleKeys.includes("project_manager"));
      const canOpenAnyLinkedClaim =
        actor.globalRoleKeys.some(role =>
          [
            "chairman",
            "general_manager",
            "deputy_general_manager",
            "comprehensive_director",
            "comprehensive_staff",
            "finance_staff",
            "finance_accountant",
            "finance_director"
          ].includes(role)
        ) ||
        actor.projectRoleKeys.some(role =>
          ["project_manager", "finance_staff", "finance_accountant", "finance_director"].includes(role)
        );
      const latest = Array.isArray(row.submissions) ? row.submissions.at(-1) : null;
      const frozenDefinition = latest && typeof latest === "object" && !Array.isArray(latest) ? latest.definitionSnapshot : null;
      const entryDefinition = ["draft", "returned"].includes(row.status)
        ? GENERAL_PROCUREMENT_REQUEST_ENTRY_DEFINITION
        : frozenDefinition ?? (["abandoned", "closed"].includes(row.status) ? GENERAL_PROCUREMENT_REQUEST_ENTRY_DEFINITION : null);
      if (!entryDefinition || typeof entryDefinition !== "object" || Array.isArray(entryDefinition) || entryDefinition.key !== "general_procurement.request" || entryDefinition.version !== 2) throw new ConflictException("提交字段定义已失效，请联系管理员核对");
      return { id: row.id, code: row.code, entryDefinition, requestProtocolVersion: 2, scope: row.scope, projectId: row.projectId, projectName: project?.name ?? "公司日常",
        companyEntityId: row.companyEntityId, companyName: row.companyNameSnapshot, applicantName: row.applicantNameSnapshot,
        category: row.category, categoryLabel: GENERAL_PROCUREMENT_CATEGORIES.find(item => item.key === row.category)?.label ?? "其他物资或服务",
        reason: row.reason, lines: row.lines, estimatedAmount: generalRequestEstimateText(row.estimatedAmount), lineSummary: generalRequestLineSummary(row.lines as unknown as GeneralProcurementRequestLine[]), requestedAmountCents: row.requestedAmountCents?.toString() ?? null, status: row.status,
        statusLabel: GENERAL_PROCUREMENT_STATUS_LABELS[row.status], revision: row.revision,
        closedAt: row.closedAt ?? null,
        closedByName: row.closedByUserId ? userNameById.get(row.closedByUserId) ?? null : null,
        closeNote: row.closeNote ?? null,
        closeAttachments,
        canEdit, canSubmit: canEdit,
        canDeleteDraft: row.status === "draft" && row.applicantUserId === actorUserId && !row.approvalInstanceId,
        canAbandon,
        canReview: reviewDuties.length > 0, reviewDuties,
        canProcure: row.status === "approved_pending_procurement" && isComprehensiveActor,
        canWithdraw: row.applicantUserId === actorUserId && row.status === "approval_pending" && round?.status === "in_progress" && canWithdrawBeforeFirstApprovalFromLoaded(round, actions),
        canArchive: false,
        canRequestPayment,
        canAdvanceReimburse,
        advanceReimburseBlockedReason,
        canClose,
        canCancelPayment: false, archive: null,
        mergedReimbursement: mergedReimbursementClaim
          ? {
              claimId: mergedReimbursementClaim.id,
              claimCode: mergedReimbursementClaim.code,
              claimStatus: mergedReimbursementClaim.status,
              applicantName: mergedReimbursementClaim.applicantNameSnapshot,
              payeeName: mergedReimbursementClaim.payeeNameSnapshot ?? mergedReimbursementClaim.applicantNameSnapshot,
              totalAmountCents: mergedReimbursementClaim.requestedAmountCents.toString(),
              fundedAmountCents: mergedReimbursementClaim.fundedAmountCents.toString(),
              linkedProcurementCount: mergedReimbursementClaim.linkedProcurementCount,
              linkedProcurementCodes: mergedReimbursementClaim.linkedProcurementCodes,
              isMergedReimbursement: mergedReimbursementClaim.linkedProcurementCount > 1,
              canOpen:
                mergedReimbursementClaim.status === "draft"
                  ? mergedReimbursementClaim.handledByUserId === actorUserId
                  : canOpenAnyLinkedClaim ||
                    mergedReimbursementClaim.handledByUserId === actorUserId ||
                    mergedReimbursementClaim.applicantUserId === actorUserId
            }
          : null,
        mergedReimbursements: visibleReimbursementClaims.map(claim => ({
          claimId: claim.id,
          claimCode: claim.code,
          claimStatus: claim.status,
          applicantName: claim.applicantNameSnapshot,
          payeeName: claim.payeeNameSnapshot ?? claim.applicantNameSnapshot,
          totalAmountCents: claim.requestedAmountCents.toString(),
          fundedAmountCents: claim.fundedAmountCents.toString(),
          linkedProcurementCount: claim.linkedProcurementCount,
          linkedProcurementCodes: claim.linkedProcurementCodes,
          isMergedReimbursement: claim.linkedProcurementCount > 1,
          canOpen:
            claim.status === "draft"
              ? claim.handledByUserId === actorUserId
              : canOpenAnyLinkedClaim ||
                claim.handledByUserId === actorUserId ||
                claim.applicantUserId === actorUserId
        })),
        invoiceAttachments,
        payments: visibleLinkedClaims.map(claim => ({
          id: claim.id,
          code: claim.code,
          claimType: claim.claimType,
          status: claim.status,
          payeeName: claim.payeeNameSnapshot ?? claim.applicantNameSnapshot ?? null,
          applicantName: claim.applicantNameSnapshot ?? null,
          requestedAmountCents: claim.requestedAmountCents.toString(),
          fundedAmountCents: claim.fundedAmountCents.toString(),
          linkedProcurementCount: claim.linkedProcurementCount,
          linkedProcurementCodes: claim.linkedProcurementCodes,
          isMergedReimbursement: claim.linkedProcurementCount > 1,
          createdAt: claim.createdAt,
          canOpen:
            claim.status === "draft"
              ? claim.handledByUserId === actorUserId
              : canOpenAnyLinkedClaim ||
                claim.handledByUserId === actorUserId ||
                claim.applicantUserId === actorUserId,
          canCancel: false
        })),
        paymentSummary: {
          paymentCount: activeLinkedClaims.length,
          totalRequestedAmountCents: totalRequestedAmountCents.toString(),
          totalPaidAmountCents: totalPaidAmountCents.toString(),
          reservedAmountCents: totalRequestedAmountCents.toString(),
          availableAmountCents: null
        },
        settlementSummary,
        nextStepLabel,
        nextStepNote,
        currentNodeName:
          row.status === "approval_pending"
            ? round && isParallelApprovalRound(round.frozenNodes)
              ? "多人审批"
              : round && Array.isArray(round.frozenNodes) && round.frozenNodes[round.currentNodeIndex]
                ? formatApprovalNodeName(round.frozenNodes[round.currentNodeIndex])
                : "审批中"
            : null, requiresSelfReviewConfirmation: reviewDuties.length > 0 && row.applicantUserId === actorUserId,
        submissions: row.submissions,
        approvals: rounds.map(item => ({
          id: item.id,
          status: item.status,
          nodes: Array.isArray(item.frozenNodes)
            ? (item.frozenNodes as Array<Record<string, unknown>>).map(node => ({
                name: String(node.name),
                approved: Array.isArray(node.approvedRoleKeys) && node.approvedRoleKeys.length > 0
              }))
            : [],
          actions: actions
            .filter(action => action.approvalInstanceId === item.id && ["approve", "return_to_applicant", "withdraw"].includes(action.action))
            .map(action => ({
              action: action.action,
              actorName: userNameById.get(action.actorUserId) ?? "原办理人",
              comment: action.comment,
              createdAt: action.createdAt,
              signed: Boolean(action.signatureFileIdSnapshot)
            }))
        })),
        createdAt: row.createdAt, updatedAt: row.updatedAt };
    });
  }

}
