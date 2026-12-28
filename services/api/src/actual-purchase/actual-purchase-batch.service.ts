import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import {
  assertRefundNotBeforePaymentChinaDate,
  chinaDateOnly,
  normalizeBusinessAmount,
  normalizeBusinessQuantity,
  requiredPastChinaDate,
  type RoleKey
} from "@jiangkong/shared-domain";
import { confirmApprovalSelfReview } from "../approval/approval-self-review";
import { snapshotApprovalSignature, withApprovalIdentity } from "../approval/approval-signature-snapshot";
import {
  assertCanWithdrawApprovalInstanceBeforeFirstApproval,
  findApprovalInstanceIdsWithApprovals
} from "../approval/approval-withdrawal-guard";
import { AuthService } from "../auth/auth.service";
import { AuditService } from "../audit/audit.service";
import { isActiveSuperAdmin } from "../auth/super-admin-check";
import { PrismaService } from "../database/prisma.service";
import {
  assertProcurementFreeOfActiveReimbursementLinks,
  lockProcurementsInCanonicalOrder
} from "../expense-claim/expense-claim-procurement-links";
import { projectClaimPaymentCapacity } from "../expense-claim/other-project-payment";
import { loadPositionsByIdsCached } from "../auth/position-catalog-cache";
import { formatMoneyCentsAsYuan, moneyCentsToApi, parseMoneyCentsInput } from "../money/decimal-money";
import {
  occurredBeforeEffectiveDate,
  readAffiliateSnapshot,
  readOperatingLedgerEffectiveDate,
  sourceJson
} from "../operating-ledger/formal-operating-source.helpers";
import { OperatingLedgerService } from "../operating-ledger/operating-ledger.service";
import { appendPaymentFinancialFunding } from "../payment/payment-financial-funding";
import { deriveSpotProcurementPaymentExecutionStatus } from "../spot-procurement/spot-procurement-payment-status";
import {
  assertActualPurchaseBatchCommitment,
  assertActualPurchaseBatchExecution,
  calculateActualPurchaseBatchCapacity,
  formatYuan,
  type ActualPurchaseBatchCapacity,
  type ActualPurchaseBatchCapacityPayment
} from "./actual-purchase-batch-capacity";
import { ActualPurchaseBatchNotificationService } from "./actual-purchase-batch-notification.service";
import type {
  AbandonActualPurchaseBatchCorrectionDto,
  CreateActualPurchaseBatchDto,
  CreateBatchSpotPaymentDto,
  ConfirmActualPurchaseBatchCorrectionDto,
  RecordActualPurchaseBatchRefundDto,
  RequestActualPurchaseBatchCorrectionDto,
  ResubmitActualPurchaseBatchCorrectionDto,
  UpdateActualPurchaseBatchCorrectionDraftDto,
  UpdateActualPurchaseBatchDto,
  WithdrawActualPurchaseBatchCorrectionDto
} from "./actual-purchase-batch.dto";

export const ACTUAL_PURCHASE_BATCH_SOURCE_TYPE = "actual_purchase_batch";
const FINANCE_ROLES = ["finance_staff", "finance_director", "comprehensive_director"] as const;
const BATCH_SPOT_ACTIVE_STATUSES = ["approval_pending", "approved", "approved_pending_payment", "partially_paid", "paid", "settled"] as const;
const BATCH_CLAIM_ACTIVE_STATUSES = ["approval_pending", "approved_pending_payment", "partially_paid", "paid", "offset_completed"] as const;
type BatchCostCategoryCode = "material" | "project_daily_expense" | "site_construction_and_measures" | "other_project_cost";
const BATCH_COST_CATEGORY_BY_PROCUREMENT = {
  procurement_office_supplies: "project_daily_expense",
  procurement_construction_tools: "site_construction_and_measures",
  procurement_gifts: "project_daily_expense",
  procurement_logistics: "project_daily_expense",
  procurement_meals: "project_daily_expense",
  procurement_utilities: "project_daily_expense",
  procurement_other: "other_project_cost"
} as const;

interface BatchRow {
  id: string;
  idempotencyKey: string;
  payloadFingerprint: string;
  kind: string;
  procurementId: string;
  procurementVersionId: string | null;
  projectId: string | null;
  companyEntityId: string | null;
  supplierName: string;
  totalAmountCents: bigint;
  effectiveTotalAmountCents: bigint;
  status: string;
  costVersion: number;
  costConfirmedAt: Date | null;
  costConfirmedByUserId: string | null;
  costFactId: string | null;
  note: string | null;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class ActualPurchaseBatchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly ledger: OperatingLedgerService,
    private readonly auth: AuthService,
    private readonly notifications?: ActualPurchaseBatchNotificationService
  ) {}

  private fingerprint(value: unknown): string {
    return createHash("sha256").update(JSON.stringify(value, (_key, item) => typeof item === "bigint" ? item.toString() : item), "utf8").digest("hex");
  }

  private text(value: unknown, label: string): string {
    const text = typeof value === "string" ? value.trim() : "";
    if (!text) throw new BadRequestException(`请填写${label}`);
    return text;
  }

  private optional(value: unknown): string | null {
    const text = typeof value === "string" ? value.trim() : "";
    return text || null;
  }

  private async actorRolesByProject(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    rawProjectIds: readonly (string | null)[]
  ): Promise<{ globalRoles: RoleKey[]; rolesByProject: Map<string, RoleKey[]>; isSuperAdmin: boolean }> {
    const hasNullProject = rawProjectIds.some((id) => !id);
    const projectIds = [...new Set(rawProjectIds.filter((id): id is string => typeof id === "string" && id.length > 0))];
    if (projectIds.length === 0 || (projectIds.length === 1 && !hasNullProject)) {
      const singleProjectId = projectIds[0] ?? null;
      const { roles, isSuperAdmin } = await this.resolveActorAccess(tx, actorUserId, singleProjectId);
      const rolesByProject = new Map<string, RoleKey[]>();
      if (singleProjectId) rolesByProject.set(singleProjectId, roles);
      return { globalRoles: singleProjectId ? [] : roles, rolesByProject, isSuperAdmin };
    }
    const user = await tx.user.findUnique({ where: { id: actorUserId }, select: { id: true, isActive: true } });
    if (!user?.isActive) throw new ForbiddenException("当前账号不存在或已停用");
    const [globalAssignments, projectAssignments, members] = await Promise.all([
      tx.userPosition.findMany({ where: { userId: actorUserId, projectId: null }, select: { positionId: true } }),
      tx.userPosition.findMany({ where: { userId: actorUserId, projectId: { in: projectIds } }, select: { positionId: true, projectId: true } }),
      tx.projectMember.findMany({ where: { userId: actorUserId, projectId: { in: projectIds } }, select: { positionKey: true, projectId: true } })
    ]);
    const positionIds = [...new Set([...globalAssignments, ...projectAssignments].map((row) => row.positionId))];
    const positions = positionIds.length
      ? await loadPositionsByIdsCached(tx, positionIds)
      : [];
    const positionKeyById = new Map(positions.map((row) => [row.id, row.key as RoleKey]));
    const globalRoles = [...new Set(
      globalAssignments
        .map((row) => positionKeyById.get(row.positionId))
        .filter((key): key is RoleKey => Boolean(key))
    )];
    const isSuperAdmin = globalRoles.includes("super_admin") || await isActiveSuperAdmin(tx, actorUserId);
    if (isSuperAdmin) {
      const rolesByProject = new Map<string, RoleKey[]>();
      for (const projectId of projectIds) rolesByProject.set(projectId, []);
      return { globalRoles: [], rolesByProject, isSuperAdmin: true };
    }
    const rolesByProject = new Map<string, RoleKey[]>();
    for (const projectId of projectIds) {
      const roles = new Set<RoleKey>(globalRoles);
      for (const assignment of projectAssignments) {
        if (assignment.projectId === projectId) {
          const key = positionKeyById.get(assignment.positionId);
          if (key) roles.add(key);
        }
      }
      for (const member of members) {
        if (member.projectId === projectId) roles.add(member.positionKey as RoleKey);
      }
      rolesByProject.set(projectId, [...roles]);
    }
    return { globalRoles, rolesByProject, isSuperAdmin: false };
  }

  private async resolveActorAccess(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    projectId: string | null
  ): Promise<{ roles: RoleKey[]; isSuperAdmin: boolean }> {
    const user = await tx.user.findUnique({ where: { id: actorUserId }, select: { id: true, isActive: true } });
    if (!user?.isActive) throw new ForbiddenException("当前账号不存在或已停用");
    const globalAssignments = await tx.userPosition.findMany({ where: { userId: actorUserId, projectId: null }, select: { positionId: true } });
    const globalPositionIds = globalAssignments.map((row) => row.positionId);
    const globalPositions = globalPositionIds.length
      ? await loadPositionsByIdsCached(tx, globalPositionIds)
      : [];
    const roles = new Set<string>(globalPositions.map((row) => row.key));
    const isSuperAdmin = roles.has("super_admin") || await isActiveSuperAdmin(tx, actorUserId);
    if (isSuperAdmin) return { roles: [], isSuperAdmin: true };
    if (projectId) {
      const [projectAssignments, members] = await Promise.all([
        tx.userPosition.findMany({ where: { userId: actorUserId, projectId }, select: { positionId: true } }),
        tx.projectMember.findMany({ where: { userId: actorUserId, projectId }, select: { positionKey: true } })
      ]);
      const projectPositionIds = projectAssignments.map((row) => row.positionId);
      const projectPositions = projectPositionIds.length
        ? await loadPositionsByIdsCached(tx, projectPositionIds)
        : [];
      for (const row of projectPositions) roles.add(row.key);
      for (const member of members) roles.add(member.positionKey);
    }
    return { roles: [...roles] as RoleKey[], isSuperAdmin: false };
  }

  private async requireAnyRole(tx: Prisma.TransactionClient, actorUserId: string, projectId: string | null, allowed: readonly string[], message: string): Promise<RoleKey[]> {
    const { roles, isSuperAdmin } = await this.resolveActorAccess(tx, actorUserId, projectId);
    if (isSuperAdmin) throw new ForbiddenException("技术管理员账号不得参与实际采购业务操作与审批");
    if (!roles.some((role) => allowed.includes(role))) throw new ForbiddenException(message);
    return roles;
  }

  private normalizeLines(lines: CreateActualPurchaseBatchDto["lines"]) {
    return lines.map((line, index) => {
      const materialName = this.text(line.materialName, `第${index + 1}行实际采购事项`);
      let quantity: string | null;
      let unitPrice: string | null;
      try {
        quantity = line.quantity?.trim() ? normalizeBusinessQuantity(line.quantity.trim()) : null;
        unitPrice = line.unitPrice?.trim() ? normalizeBusinessAmount(line.unitPrice.trim()) : null;
      } catch (error) {
        throw new BadRequestException(`第${index + 1}行实际采购数量或单价：${error instanceof Error ? error.message : "请填写有效数值"}`);
      }
      const amountCents = line.amountCents?.trim()
        ? parseMoneyCentsInput(line.amountCents, `第${index + 1}行实际金额`, `请填写正确的第${index + 1}行实际金额（元，不能为负数）`)
        : null;
      return {
        sortOrder: index + 1,
        materialName,
        specification: this.optional(line.specification),
        unit: this.optional(line.unit),
        quantity: quantity ? new Prisma.Decimal(quantity) : null,
        unitPrice: unitPrice ? new Prisma.Decimal(unitPrice) : null,
        amountCents,
        note: this.optional(line.note)
      };
    });
  }

  private async loadSpotProcurement(tx: Prisma.TransactionClient, procurementId: string) {
    const procurement = await tx.spotProcurement.findUnique({ where: { id: procurementId }, select: { id: true, projectId: true, currentVersionId: true, status: true, code: true } });
    if (!procurement) throw new NotFoundException("零星材料采购申请不存在");
    if (procurement.status !== "approved_in_progress" || !procurement.currentVersionId) throw new ConflictException("零星材料采购未完成审批，不能记录实际采购批次");
    const version = await tx.spotProcurementVersion.findUnique({ where: { id: procurement.currentVersionId } });
    if (!version || version.status !== "approved") throw new ConflictException("零星材料采购批准版本已变化，请刷新后重试");
    return { procurement, version };
  }

  async create(actorUserId: string, input: CreateActualPurchaseBatchDto) {
    const totalAmountCents = parseMoneyCentsInput(input.totalAmountCents, "实际采购总金额", "请填写大于 0 的实际采购总金额（元）");
    if (totalAmountCents <= 0n) throw new BadRequestException("实际采购总金额必须大于 0");
    const supplierName = this.text(input.supplierName, "实际供应商名称");
    const lines = this.normalizeLines(input.lines);
    const fingerprint = this.fingerprint({ actorUserId, input: { ...input, supplierName, totalAmountCents: totalAmountCents.toString(), lines: lines.map((line) => ({ ...line, quantity: line.quantity?.toString() ?? null, unitPrice: line.unitPrice?.toString() ?? null, amountCents: line.amountCents?.toString() ?? null })) } });
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`actual-purchase-batch:${input.idempotencyKey}`}, 0))::text AS "lockResult"`);
      const existing = await tx.actualPurchaseBatch.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (existing) {
        if (existing.payloadFingerprint !== fingerprint) throw new ConflictException("重复提交的实际采购批次内容不一致，请刷新后核对");
        return this.detailView(tx, existing, actorUserId);
      }
      let projectId: string | null;
      let companyEntityId: string | null;
      let procurementVersionId: string | null = null;
      if (input.kind === "spot_material") {
        if (typeof (tx as { expenseClaimProcurementLink?: { findFirst?: unknown } }).expenseClaimProcurementLink?.findFirst === "function") {
          await lockProcurementsInCanonicalOrder(tx, "spot_material", [input.procurementId]);
          await assertProcurementFreeOfActiveReimbursementLinks(tx, {
            kind: "spot_material",
            procurementId: input.procurementId,
            actionLabel: "登记实际采购批次"
          });
        }
        const { procurement, version } = await this.loadSpotProcurement(tx, input.procurementId);
        const roles = await this.requireAnyRole(tx, actorUserId, procurement.projectId, ["material_staff", "material_director"], "只有项目物资员或物资部主管可以记录实际采购批次");
        if (actorUserId !== version.handlerUserId && !roles.includes("material_director")) throw new ForbiddenException("只有采购经办人或物资部主管可以记录实际采购批次");
        projectId = procurement.projectId;
        companyEntityId = null;
        procurementVersionId = version.id;
      } else {
        await this.requireAnyRole(tx, actorUserId, null, ["comprehensive_director", "comprehensive_staff"], "只有综合部主管或综合部综合员可以记录综合采购实际批次");
        if (typeof (tx as { expenseClaimProcurementLink?: { findFirst?: unknown } }).expenseClaimProcurementLink?.findFirst === "function") {
          await lockProcurementsInCanonicalOrder(tx, "general", [input.procurementId]);
          await assertProcurementFreeOfActiveReimbursementLinks(tx, {
            kind: "general",
            procurementId: input.procurementId,
            actionLabel: "登记实际采购批次"
          });
        }
        const procurement = await tx.generalProcurement.findUnique({ where: { id: input.procurementId } });
        if (!procurement) throw new NotFoundException("综合采购申请不存在");
        if (procurement.requestProtocolVersion !== 2) throw new ConflictException("历史综合采购请沿用原付款入口");
        if (!["approved_pending_procurement", "archived"].includes(procurement.status)) throw new ConflictException("综合采购申请未完成审批，不能记录实际采购批次");
        projectId = procurement.projectId;
        const requestedCompanyId = input.companyEntityId?.trim() || procurement.companyEntityId?.trim() || null;
        if (requestedCompanyId) {
          const company = await tx.companyEntity.findFirst({ where: { id: requestedCompanyId, isActive: true }, select: { id: true } });
          if (!company) throw new BadRequestException("费用承担公司不存在或已停用");
          companyEntityId = company.id;
        } else {
          companyEntityId = null;
        }
      }
      const row = await tx.actualPurchaseBatch.create({
        data: {
          idempotencyKey: input.idempotencyKey,
          payloadFingerprint: fingerprint,
          kind: input.kind,
          procurementId: input.procurementId,
          procurementVersionId,
          projectId,
          companyEntityId,
          supplierName,
          totalAmountCents,
          effectiveTotalAmountCents: totalAmountCents,
          status: "recorded",
          note: this.optional(input.note),
          createdByUserId: actorUserId,
          lines: { createMany: { data: lines } }
        }
      });
      await this.audit.record(tx, { actorUserId, action: "actual_purchase_batch.create", businessType: "actual_purchase_batch", businessId: row.id, metadata: { kind: row.kind, procurementId: row.procurementId, supplierName, totalAmountCents: totalAmountCents.toString(), lineCount: lines.length } });
      return this.detailView(tx, row, actorUserId);
    });
  }

  async update(actorUserId: string, batchId: string, input: UpdateActualPurchaseBatchDto) {
    const totalAmountCents = parseMoneyCentsInput(input.totalAmountCents, "实际采购总金额", "请填写大于 0 的实际采购总金额（元）");
    if (totalAmountCents <= 0n) throw new BadRequestException("实际采购总金额必须大于 0");
    const lines = this.normalizeLines(input.lines as CreateActualPurchaseBatchDto["lines"]);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ActualPurchaseBatch" WHERE "id" = ${batchId} FOR UPDATE`);
      const batch = await tx.actualPurchaseBatch.findUnique({ where: { id: batchId } });
      if (!batch) throw new NotFoundException("实际采购批次不存在");
      await this.requireAnyRole(tx, actorUserId, batch.projectId, batch.kind === "spot_material" ? ["material_staff", "material_director"] : ["comprehensive_director", "comprehensive_staff"], "当前账号不能修改实际采购批次");
      if (batch.costVersion > 0) throw new ConflictException("实际采购批次成本已确认，请从统一更正入口办理");
      const [spotPayments, claims] = await Promise.all([
        tx.spotProcurementPayment.count({ where: { actualPurchaseBatchId: batchId } }),
        tx.expenseClaim.count({ where: { actualPurchaseBatchId: batchId } })
      ]);
      if (spotPayments + claims > 0) throw new ConflictException("实际采购批次已关联付款，不能直接修改，请新增批次或办理更正");
      const supplierName = this.text(input.supplierName, "实际供应商名称");
      await tx.actualPurchaseBatchLine.deleteMany({ where: { batchId } });
      const updated = await tx.actualPurchaseBatch.update({
        where: { id: batchId },
        data: { supplierName, totalAmountCents, effectiveTotalAmountCents: totalAmountCents, note: this.optional(input.note), lines: { createMany: { data: lines } } }
      });
      await this.audit.record(tx, { actorUserId, action: "actual_purchase_batch.update", businessType: "actual_purchase_batch", businessId: batchId, metadata: { supplierName, totalAmountCents: totalAmountCents.toString(), lineCount: lines.length } });
      return this.detailView(tx, updated, actorUserId);
    });
  }

  async list(actorUserId: string, query: { procurementId?: string; kind?: string }) {
    const rows = await this.prisma.actualPurchaseBatch.findMany({ where: { ...(query.procurementId ? { procurementId: query.procurementId } : {}), ...(query.kind ? { kind: query.kind } : {}) }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 100 });
    if (!rows.length) return { items: [] };
    const readTx = this.prisma as unknown as Prisma.TransactionClient;
    const { globalRoles, rolesByProject, isSuperAdmin } = await this.actorRolesByProject(
      readTx,
      actorUserId,
      rows.map((row) => row.projectId)
    );
    if (isSuperAdmin) return { items: [] };
    const readerRoles = new Set(["comprehensive_director", "comprehensive_staff", "finance_staff", "finance_accountant", "finance_director", "material_director", "chairman", "general_manager", "deputy_general_manager", "project_manager"]);
    const visible = rows.filter((row) => {
      if (row.createdByUserId === actorUserId) return true;
      const roles = row.projectId ? (rolesByProject.get(row.projectId) ?? globalRoles) : globalRoles;
      return roles.some((role) => readerRoles.has(role));
    });
    if (!visible.length) return { items: [] };
    return { items: await this.detailViewsBatch(readTx, visible, actorUserId) };
  }

  async detail(actorUserId: string, batchId: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ActualPurchaseBatch" WHERE "id" = ${batchId}`);
      const batch = await tx.actualPurchaseBatch.findUnique({ where: { id: batchId } });
      if (!batch) throw new NotFoundException("实际采购批次不存在");
      const { roles, isSuperAdmin } = await this.resolveActorAccess(tx, actorUserId, batch.projectId);
      if (isSuperAdmin || (batch.createdByUserId !== actorUserId && !roles.some((role) => ["comprehensive_director", "comprehensive_staff", "finance_staff", "finance_accountant", "finance_director", "material_director", "chairman", "general_manager", "deputy_general_manager", "project_manager"].includes(role)))) throw new ForbiddenException("当前账号无权查看该实际采购批次");
      return this.detailView(tx, batch, actorUserId);
    });
  }

  private batchView(row: BatchRow) {
    return {
      id: row.id,
      kind: row.kind,
      procurementId: row.procurementId,
      procurementVersionId: row.procurementVersionId,
      projectId: row.projectId,
      companyEntityId: row.companyEntityId,
      supplierName: row.supplierName,
      totalAmountCents: moneyCentsToApi(row.totalAmountCents),
      effectiveTotalAmountCents: moneyCentsToApi(row.effectiveTotalAmountCents),
      status: row.status,
      costVersion: row.costVersion,
      costConfirmedAt: row.costConfirmedAt,
      costConfirmedByUserId: row.costConfirmedByUserId,
      note: row.note,
      createdByUserId: row.createdByUserId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt
    };
  }

  private async detailView(tx: Prisma.TransactionClient, row: BatchRow, actorUserId?: string) {
    const [view] = await this.detailViewsBatch(tx, [row], actorUserId);
    return view!;
  }

  private async detailViewsBatch(tx: Prisma.TransactionClient, rows: readonly BatchRow[], actorUserId?: string) {
    const batchIds = rows.map((row) => row.id);
    const batchIdFilter = batchIds.length === 1 ? batchIds[0]! : { in: batchIds };
    const [allLines, allSpotPayments, allClaims, allCorrections] = await Promise.all([
      tx.actualPurchaseBatchLine.findMany({ where: { batchId: batchIdFilter }, orderBy: { sortOrder: "asc" } }),
      tx.spotProcurementPayment.findMany({ where: { actualPurchaseBatchId: batchIdFilter }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
      tx.expenseClaim.findMany({ where: { actualPurchaseBatchId: batchIdFilter }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
      tx.actualPurchaseBatchCorrection.findMany({ where: { batchId: batchIdFilter }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] })
    ]);
    const allSpotPaymentIds = allSpotPayments.map((payment) => payment.id);
    const allClaimIds = allClaims.map((claim) => claim.id);
    const [allSpotExecutions, allClaimExecutions] = await Promise.all([
      allSpotPaymentIds.length
        ? tx.spotProcurementPaymentExecution.findMany({ where: { paymentId: { in: allSpotPaymentIds } }, select: { id: true, paymentId: true, amountCents: true, paidAt: true, voidedAt: true } })
        : Promise.resolve([] as Array<{ id: string; paymentId: string; amountCents: bigint; paidAt: Date; voidedAt: Date | null }>),
      allClaimIds.length
        ? tx.expenseClaimPaymentExecution.findMany({ where: { expenseClaimId: { in: allClaimIds }, status: "confirmed" }, select: { id: true, expenseClaimId: true, amountCents: true, paidAt: true } })
        : Promise.resolve([] as Array<{ id: string; expenseClaimId: string; amountCents: bigint; paidAt: Date }>)
    ]);
    const [allSpotRefunds, allClaimRefunds] = await Promise.all([
      allSpotExecutions.length
        ? tx.paymentExecutionRefund.findMany({
            where: { executionType: "spot_procurement_payment_execution", spotProcurementPaymentExecutionId: { in: allSpotExecutions.map((execution) => execution.id) } },
            select: { id: true, amountCents: true, receivedAt: true, reason: true, recordedByUserId: true, accountId: true, spotProcurementPaymentExecutionId: true },
            orderBy: [{ receivedAt: "asc" }, { createdAt: "asc" }]
          })
        : Promise.resolve([] as Array<{ id: string; amountCents: bigint; receivedAt: Date; reason: string; recordedByUserId: string; accountId: string | null; spotProcurementPaymentExecutionId: string | null }>),
      allClaimExecutions.length
        ? tx.paymentExecutionRefund.findMany({
            where: { executionType: "expense_claim_payment_execution", expenseClaimPaymentExecutionId: { in: allClaimExecutions.map((execution) => execution.id) } },
            select: { id: true, amountCents: true, receivedAt: true, reason: true, recordedByUserId: true, accountId: true, expenseClaimPaymentExecutionId: true },
            orderBy: [{ receivedAt: "asc" }, { createdAt: "asc" }]
          })
        : Promise.resolve([] as Array<{ id: string; amountCents: bigint; receivedAt: Date; reason: string; recordedByUserId: string; accountId: string | null; expenseClaimPaymentExecutionId: string | null }>)
    ]);

    const linesByBatch = new Map<string, typeof allLines>();
    for (const line of allLines) {
      const list = linesByBatch.get(line.batchId);
      if (list) list.push(line);
      else linesByBatch.set(line.batchId, [line]);
    }
    const spotPaymentsByBatch = new Map<string, typeof allSpotPayments>();
    const spotPaymentBatch = new Map<string, string>();
    for (const payment of allSpotPayments) {
      if (!payment.actualPurchaseBatchId) continue;
      spotPaymentBatch.set(payment.id, payment.actualPurchaseBatchId);
      const list = spotPaymentsByBatch.get(payment.actualPurchaseBatchId);
      if (list) list.push(payment);
      else spotPaymentsByBatch.set(payment.actualPurchaseBatchId, [payment]);
    }
    const claimsByBatch = new Map<string, typeof allClaims>();
    const claimBatch = new Map<string, string>();
    for (const claim of allClaims) {
      if (!claim.actualPurchaseBatchId) continue;
      claimBatch.set(claim.id, claim.actualPurchaseBatchId);
      const list = claimsByBatch.get(claim.actualPurchaseBatchId);
      if (list) list.push(claim);
      else claimsByBatch.set(claim.actualPurchaseBatchId, [claim]);
    }
    const correctionsByBatch = new Map<string, typeof allCorrections>();
    for (const correction of allCorrections) {
      const list = correctionsByBatch.get(correction.batchId);
      if (list) list.push(correction);
      else correctionsByBatch.set(correction.batchId, [correction]);
    }
    const pendingCorrectionIds = allCorrections
      .filter((correction) => correction.status === "pending_confirm")
      .map((correction) => correction.id);
    const activeCorrectionRounds =
      pendingCorrectionIds.length && typeof tx.approvalInstance?.findMany === "function"
        ? await tx.approvalInstance.findMany({
            where: {
              businessType: "actual_purchase_batch_correction",
              businessId: { in: pendingCorrectionIds },
              status: { in: ["in_progress", "approval_pending"] }
            },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: { id: true, businessId: true, currentNodeIndex: true, frozenNodes: true }
          })
        : [];
    const activeRoundByCorrectionId = new Map<
      string,
      { id: string; businessId: string; currentNodeIndex: number; frozenNodes: Prisma.JsonValue }
    >();
    for (const round of activeCorrectionRounds) {
      if (!activeRoundByCorrectionId.has(round.businessId)) {
        activeRoundByCorrectionId.set(round.businessId, round);
      }
    }
    const approvedCorrectionRoundIds = await findApprovalInstanceIdsWithApprovals(
      tx,
      [...activeRoundByCorrectionId.values()]
    );

    const spotExecutionPayment = new Map(allSpotExecutions.map((execution) => [execution.id, execution.paymentId]));
    const activeSpotExecutionIds = new Set(
      allSpotExecutions.filter((execution) => execution.voidedAt === null).map((execution) => execution.id)
    );
    const claimExecutionClaim = new Map(allClaimExecutions.map((execution) => [execution.id, execution.expenseClaimId]));
    const spotExecutionsByPayment = new Map<string, Array<{ id: string; amountCents: bigint; paidAt: Date; voidedAt: Date | null }>>();
    for (const execution of allSpotExecutions) {
      const list = spotExecutionsByPayment.get(execution.paymentId);
      const item = { id: execution.id, amountCents: execution.amountCents, paidAt: execution.paidAt, voidedAt: execution.voidedAt };
      if (list) list.push(item);
      else spotExecutionsByPayment.set(execution.paymentId, [item]);
    }
    const claimExecutionsByClaim = new Map<string, Array<{ id: string; amountCents: bigint; paidAt: Date }>>();
    for (const execution of allClaimExecutions) {
      const list = claimExecutionsByClaim.get(execution.expenseClaimId);
      const item = { id: execution.id, amountCents: execution.amountCents, paidAt: execution.paidAt };
      if (list) list.push(item);
      else claimExecutionsByClaim.set(execution.expenseClaimId, [item]);
    }

    const spotRefundsByBatch = new Map<string, typeof allSpotRefunds>();
    const spotRefundSumByExecution = new Map<string, bigint>();
    const refundsByPayment = new Map<string, bigint>();
    for (const refund of allSpotRefunds) {
      const execId = refund.spotProcurementPaymentExecutionId;
      if (!execId) continue;
      const isActiveExecution = activeSpotExecutionIds.has(execId);
      if (isActiveExecution) {
        spotRefundSumByExecution.set(execId, (spotRefundSumByExecution.get(execId) ?? 0n) + refund.amountCents);
      }
      const paymentId = spotExecutionPayment.get(execId);
      if (!paymentId) continue;
      if (isActiveExecution) {
        refundsByPayment.set(paymentId, (refundsByPayment.get(paymentId) ?? 0n) + refund.amountCents);
      }
      const batchId = spotPaymentBatch.get(paymentId);
      if (!batchId) continue;
      const list = spotRefundsByBatch.get(batchId);
      if (list) list.push(refund);
      else spotRefundsByBatch.set(batchId, [refund]);
    }

    const claimRefundsByBatch = new Map<string, typeof allClaimRefunds>();
    const claimRefundSumByExecution = new Map<string, bigint>();
    for (const refund of allClaimRefunds) {
      const execId = refund.expenseClaimPaymentExecutionId;
      if (!execId) continue;
      claimRefundSumByExecution.set(execId, (claimRefundSumByExecution.get(execId) ?? 0n) + refund.amountCents);
      const claimId = claimExecutionClaim.get(execId);
      if (!claimId) continue;
      refundsByPayment.set(claimId, (refundsByPayment.get(claimId) ?? 0n) + refund.amountCents);
      const batchId = claimBatch.get(claimId);
      if (!batchId) continue;
      const list = claimRefundsByBatch.get(batchId);
      if (list) list.push(refund);
      else claimRefundsByBatch.set(batchId, [refund]);
    }

    return rows.map((row) => {
      const lines = linesByBatch.get(row.id) ?? [];
      const spotPayments = spotPaymentsByBatch.get(row.id) ?? [];
      const claims = claimsByBatch.get(row.id) ?? [];
      const corrections = correctionsByBatch.get(row.id) ?? [];
      const spotRefunds = spotRefundsByBatch.get(row.id) ?? [];
      const claimRefunds = claimRefundsByBatch.get(row.id) ?? [];
      const capacityPayments: ActualPurchaseBatchCapacityPayment[] = [
        ...spotPayments.map((payment) => ({
          requestedAmountCents: payment.approvalAmountCents,
          paidAmountCents: payment.paidAmountCents,
          refundedAmountCents: refundsByPayment.get(payment.id) ?? 0n,
          countsAgainstBatch: (BATCH_SPOT_ACTIVE_STATUSES as readonly string[]).includes(payment.status)
        })),
        ...claims.map((claim) => ({
          requestedAmountCents: claim.requestedAmountCents,
          paidAmountCents: claim.fundedAmountCents,
          refundedAmountCents: refundsByPayment.get(claim.id) ?? 0n,
          countsAgainstBatch: (BATCH_CLAIM_ACTIVE_STATUSES as readonly string[]).includes(claim.status)
        }))
      ];
      const computedCapacity = calculateActualPurchaseBatchCapacity(
        row.effectiveTotalAmountCents,
        capacityPayments
      );
      return {
        ...this.batchView(row),
        lines: lines.map((line) => ({
          id: line.id,
          sortOrder: line.sortOrder,
          materialName: line.materialName,
          specification: line.specification,
          unit: line.unit,
          quantity: line.quantity?.toString() ?? null,
          unitPrice: line.unitPrice?.toString() ?? null,
          amountCents: line.amountCents?.toString() ?? null,
          note: line.note
        })),
        payments: [
          ...spotPayments.map((payment) => ({
            id: payment.id,
            paymentKind: "spot_procurement_payment" as const,
            code: payment.code,
            merchantName: payment.merchantNameSnapshot,
            requestedAmountCents: payment.approvalAmountCents.toString(),
            paidAmountCents: payment.paidAmountCents.toString(),
            refundedAmountCents: refundsByPayment.get(payment.id)?.toString() ?? "0",
            status: payment.status,
            executions: (spotExecutionsByPayment.get(payment.id) ?? [])
              .filter((execution) => execution.voidedAt === null)
              .map((execution) => ({
                id: execution.id,
                amountCents: execution.amountCents.toString(),
                paidAt: execution.paidAt,
                refundableAmountCents: (execution.amountCents - (spotRefundSumByExecution.get(execution.id) ?? 0n)).toString()
              }))
          })),
          ...claims.map((claim) => ({
            id: claim.id,
            paymentKind: "expense_claim" as const,
            code: claim.code,
            merchantName: claim.payeeNameSnapshot ?? claim.applicantNameSnapshot,
            requestedAmountCents: claim.requestedAmountCents.toString(),
            paidAmountCents: claim.fundedAmountCents.toString(),
            refundedAmountCents: refundsByPayment.get(claim.id)?.toString() ?? "0",
            status: claim.status,
            executions: (claimExecutionsByClaim.get(claim.id) ?? []).map((execution) => ({
              id: execution.id,
              amountCents: execution.amountCents.toString(),
              paidAt: execution.paidAt,
              refundableAmountCents: (execution.amountCents - (claimRefundSumByExecution.get(execution.id) ?? 0n)).toString()
            }))
          }))
        ].sort((left, right) => left.code.localeCompare(right.code)),
        capacity: {
          paidAmountCents: computedCapacity.paidAmountCents.toString(),
          refundedAmountCents: computedCapacity.refundedAmountCents.toString(),
          netPaidAmountCents: computedCapacity.netPaidAmountCents.toString(),
          outstandingCommittedAmountCents: computedCapacity.outstandingCommittedAmountCents.toString(),
          availableAmountCents: computedCapacity.availableAmountCents.toString(),
          payableNowAmountCents: computedCapacity.payableNowAmountCents.toString(),
          overpaidAmountCents: computedCapacity.overpaidAmountCents.toString(),
          paymentStatus: computedCapacity.paymentStatus,
          suspended: computedCapacity.suspended,
          suspendReason: computedCapacity.suspendReason
        },
        costContribution: {
          originalTotalAmountCents: row.totalAmountCents.toString(),
          effectiveTotalAmountCents: row.effectiveTotalAmountCents.toString(),
          confirmedCostAmountCents: row.costVersion > 0 ? row.effectiveTotalAmountCents.toString() : "0",
          costVersion: row.costVersion,
          note: row.costVersion > 0 ? "整批成本只按首个付款/报销确认一次；多付退款只改净付款与容量，不减已确认采购成本" : "首批付款或垫付报销通过时确认整批成本"
        },
        refunds: [
          ...spotRefunds.map((refund) => ({
            id: refund.id,
            executionType: "spot_procurement_payment_execution" as const,
            executionId: refund.spotProcurementPaymentExecutionId,
            paymentId: refund.spotProcurementPaymentExecutionId ? spotExecutionPayment.get(refund.spotProcurementPaymentExecutionId) ?? null : null,
            amountCents: refund.amountCents.toString(),
            receivedAt: refund.receivedAt,
            reason: refund.reason,
            accountId: refund.accountId,
            recordedByUserId: refund.recordedByUserId
          })),
          ...claimRefunds.map((refund) => ({
            id: refund.id,
            executionType: "expense_claim_payment_execution" as const,
            executionId: refund.expenseClaimPaymentExecutionId,
            paymentId: refund.expenseClaimPaymentExecutionId ? claimExecutionClaim.get(refund.expenseClaimPaymentExecutionId) ?? null : null,
            amountCents: refund.amountCents.toString(),
            receivedAt: refund.receivedAt,
            reason: refund.reason,
            accountId: refund.accountId,
            recordedByUserId: refund.recordedByUserId
          }))
        ].sort((left, right) => left.receivedAt.getTime() - right.receivedAt.getTime()),
        corrections: corrections.map((correction) => {
          const round = activeRoundByCorrectionId.get(correction.id) ?? null;
          const isApplicant = Boolean(actorUserId && correction.requestedByUserId === actorUserId);
          return {
            id: correction.id,
            status: correction.status,
            originalTotalAmountCents: correction.originalTotalAmountCents.toString(),
            correctedTotalAmountCents: correction.correctedTotalAmountCents.toString(),
            correctionDeltaCents: correction.correctionDeltaCents.toString(),
            reason: correction.reason,
            requestedByUserId: correction.requestedByUserId,
            confirmedByUserId: correction.confirmedByUserId,
            confirmedAt: correction.confirmedAt,
            createdAt: correction.createdAt,
            approvalInstanceId: round?.id ?? null,
            canWithdrawApproval:
              correction.status === "pending_confirm" &&
              isApplicant &&
              (!round || !approvedCorrectionRoundIds.has(round.id)),
            canEditDraft: correction.status === "draft" && isApplicant,
            canResubmit: correction.status === "draft" && isApplicant,
            canAbandonDraft: correction.status === "draft" && isApplicant
          };
        })
      };
    });
  }

  private async calculateCapacityInTransaction(tx: Prisma.TransactionClient, row: BatchRow) {
    const [spotPayments, claims] = await Promise.all([
      tx.spotProcurementPayment.findMany({
        where: { actualPurchaseBatchId: row.id },
        select: { id: true, status: true, approvalAmountCents: true, paidAmountCents: true }
      }),
      tx.expenseClaim.findMany({
        where: { actualPurchaseBatchId: row.id },
        select: { id: true, status: true, requestedAmountCents: true, fundedAmountCents: true }
      })
    ]);
    const spotIds = spotPayments.map((payment) => payment.id);
    const claimIds = claims.map((claim) => claim.id);
    const [spotRefunds, claimRefunds] = await Promise.all([
      spotIds.length
        ? tx.paymentExecutionRefund.findMany({
            where: {
              executionType: "spot_procurement_payment_execution",
              spotExecution: { paymentId: { in: spotIds }, voidedAt: null }
            },
            select: { amountCents: true, spotExecution: { select: { paymentId: true } } }
          })
        : Promise.resolve([] as Array<{ amountCents: bigint; spotExecution: { paymentId: string } | null }>),
      claimIds.length
        ? tx.paymentExecutionRefund.findMany({
            where: { executionType: "expense_claim_payment_execution", expenseClaimExecution: { expenseClaimId: { in: claimIds } } },
            select: { amountCents: true, expenseClaimExecution: { select: { expenseClaimId: true } } }
          })
        : Promise.resolve([] as Array<{ amountCents: bigint; expenseClaimExecution: { expenseClaimId: string } | null }>)
    ]);
    const refundsByPayment = new Map<string, bigint>();
    for (const refund of spotRefunds) {
      const paymentId = refund.spotExecution?.paymentId;
      if (paymentId) refundsByPayment.set(paymentId, (refundsByPayment.get(paymentId) ?? 0n) + refund.amountCents);
    }
    for (const refund of claimRefunds) {
      const claimId = refund.expenseClaimExecution?.expenseClaimId;
      if (claimId) refundsByPayment.set(claimId, (refundsByPayment.get(claimId) ?? 0n) + refund.amountCents);
    }
    const capacityPayments: ActualPurchaseBatchCapacityPayment[] = [
      ...spotPayments.map((payment) => ({
        requestedAmountCents: payment.approvalAmountCents,
        paidAmountCents: payment.paidAmountCents,
        refundedAmountCents: refundsByPayment.get(payment.id) ?? 0n,
        countsAgainstBatch: (BATCH_SPOT_ACTIVE_STATUSES as readonly string[]).includes(payment.status)
      })),
      ...claims.map((claim) => ({
        requestedAmountCents: claim.requestedAmountCents,
        paidAmountCents: claim.fundedAmountCents,
        refundedAmountCents: refundsByPayment.get(claim.id) ?? 0n,
        countsAgainstBatch: (BATCH_CLAIM_ACTIVE_STATUSES as readonly string[]).includes(claim.status)
      }))
    ];
    const capacity = calculateActualPurchaseBatchCapacity(row.effectiveTotalAmountCents, capacityPayments);
    return { capacity, refundsByPayment };
  }

  private async calculateCapacity(
    tx: Prisma.TransactionClient,
    batchId: string,
    options: { excludeSpotPaymentId?: string; excludeClaimId?: string } = {}
  ): Promise<ActualPurchaseBatchCapacity> {
    const row = await tx.actualPurchaseBatch.findUnique({ where: { id: batchId } });
    if (!row) throw new NotFoundException("实际采购批次不存在");
    const result = await this.calculateCapacityInTransaction(tx, row);
    if (!options.excludeSpotPaymentId && !options.excludeClaimId) return result.capacity;
    const spotPayments = await tx.spotProcurementPayment.findMany({ where: { actualPurchaseBatchId: batchId }, select: { id: true, status: true, approvalAmountCents: true, paidAmountCents: true } });
    const claims = await tx.expenseClaim.findMany({ where: { actualPurchaseBatchId: batchId }, select: { id: true, status: true, requestedAmountCents: true, fundedAmountCents: true } });
    const payments: ActualPurchaseBatchCapacityPayment[] = [
      ...spotPayments.filter((payment) => payment.id !== options.excludeSpotPaymentId).map((payment) => ({
        requestedAmountCents: payment.approvalAmountCents,
        paidAmountCents: payment.paidAmountCents,
        refundedAmountCents: result.refundsByPayment.get(payment.id) ?? 0n,
        countsAgainstBatch: (BATCH_SPOT_ACTIVE_STATUSES as readonly string[]).includes(payment.status)
      })),
      ...claims.filter((claim) => claim.id !== options.excludeClaimId).map((claim) => ({
        requestedAmountCents: claim.requestedAmountCents,
        paidAmountCents: claim.fundedAmountCents,
        refundedAmountCents: result.refundsByPayment.get(claim.id) ?? 0n,
        countsAgainstBatch: (BATCH_CLAIM_ACTIVE_STATUSES as readonly string[]).includes(claim.status)
      }))
    ];
    return calculateActualPurchaseBatchCapacity(row.effectiveTotalAmountCents, payments);
  }

  private async lockBatchInTransaction(tx: Prisma.TransactionClient, batchId: string) {
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ActualPurchaseBatch" WHERE "id" = ${batchId} FOR UPDATE`);
  }

  async assertSpotPaymentCommitInTransaction(tx: Prisma.TransactionClient, paymentId: string, requestedAmountCents: bigint) {
    const payment = await tx.spotProcurementPayment.findUnique({ where: { id: paymentId }, select: { actualPurchaseBatchId: true } });
    if (!payment?.actualPurchaseBatchId) return;
    await this.lockBatchInTransaction(tx, payment.actualPurchaseBatchId);
    const capacity = await this.calculateCapacity(tx, payment.actualPurchaseBatchId, { excludeSpotPaymentId: paymentId });
    assertActualPurchaseBatchCommitment(capacity, requestedAmountCents);
  }

  async assertSpotPaymentExecutionInTransaction(tx: Prisma.TransactionClient, paymentId: string, amountCents: bigint) {
    const payment = await tx.spotProcurementPayment.findUnique({ where: { id: paymentId }, select: { actualPurchaseBatchId: true } });
    if (!payment?.actualPurchaseBatchId) return;
    await this.lockBatchInTransaction(tx, payment.actualPurchaseBatchId);
    const capacity = await this.calculateCapacity(tx, payment.actualPurchaseBatchId);
    assertActualPurchaseBatchExecution(capacity, amountCents);
  }

  /** 只读容量快照：供垫付报销选择现有采购批次时展示剩余可付金额。 */
  async capacityForBatch(batchId: string) {
    return this.prisma.$transaction((tx) => this.calculateCapacity(tx, batchId));
  }

  async assertClaimCommitInTransaction(tx: Prisma.TransactionClient, input: { batchId: string; amountCents: bigint; excludeClaimId?: string }) {
    await this.lockBatchInTransaction(tx, input.batchId);
    const capacity = await this.calculateCapacity(tx, input.batchId, { excludeClaimId: input.excludeClaimId });
    assertActualPurchaseBatchCommitment(capacity, input.amountCents);
  }

  /** 首批付款/报销审批通过时确认整批实际成本；重复调用不产生第二笔成本。 */
  async confirmCostForSpotPaymentInTransaction(tx: Prisma.TransactionClient, paymentId: string, actorUserId: string, confirmedAt = new Date()) {
    const payment = await tx.spotProcurementPayment.findUnique({ where: { id: paymentId }, select: { actualPurchaseBatchId: true } });
    if (!payment?.actualPurchaseBatchId) return;
    await this.confirmBatchCostInTransaction(tx, payment.actualPurchaseBatchId, actorUserId, confirmedAt);
  }

  async confirmCostForClaimInTransaction(tx: Prisma.TransactionClient, claimId: string, actorUserId: string, confirmedAt = new Date()) {
    const claim = await tx.expenseClaim.findUnique({ where: { id: claimId }, select: { actualPurchaseBatchId: true } });
    if (!claim?.actualPurchaseBatchId) return;
    await this.confirmBatchCostInTransaction(tx, claim.actualPurchaseBatchId, actorUserId, confirmedAt);
  }

  private async confirmBatchCostInTransaction(tx: Prisma.TransactionClient, batchId: string, actorUserId: string, confirmedAt: Date) {
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ActualPurchaseBatch" WHERE "id" = ${batchId} FOR UPDATE`);
    const batch = await tx.actualPurchaseBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw new NotFoundException("实际采购批次不存在");
    if (batch.costVersion > 0) return;
    const factId = await this.appendBatchCostFactInTransaction(tx, batch, actorUserId, batch.totalAmountCents, confirmedAt);
    await tx.actualPurchaseBatch.update({
      where: { id: batch.id },
      data: { status: "cost_confirmed", costVersion: 1, costConfirmedAt: confirmedAt, costConfirmedByUserId: actorUserId, costFactId: factId }
    });
    await this.audit.record(tx, { actorUserId, action: "actual_purchase_batch.cost.confirm", businessType: "actual_purchase_batch", businessId: batch.id, metadata: { totalAmountCents: batch.totalAmountCents.toString(), costFactId: factId } });
  }

  private async resolveSpotMaterialCostBearingCompany(
    tx: Prisma.TransactionClient,
    projectId: string,
    affiliateBusinessPartyVersionId: string
  ): Promise<
    | { kind: "participating_company"; id: string }
    | { kind: "construction_enterprise"; id: string }
  > {
    const project =
      typeof (tx as { project?: { findUnique?: unknown } }).project?.findUnique === "function"
        ? await tx.project.findUnique({
            where: { id: projectId },
            select: { contractingMode: true, generalContractorCompanyEntityId: true }
          })
        : null;
    if (project?.contractingMode === "self_operated") {
      if (!project.generalContractorCompanyEntityId) {
        throw new BadRequestException("自营总包项目缺少总包公司配置，不能确认实际采购批次成本");
      }
      return {
        kind: "participating_company" as const,
        id: project.generalContractorCompanyEntityId
      };
    }
    return {
      kind: "construction_enterprise" as const,
      id: affiliateBusinessPartyVersionId
    };
  }

  private async appendBatchCostFactInTransaction(tx: Prisma.TransactionClient, batch: BatchRow, actorUserId: string, amountCents: bigint, occurredAt: Date): Promise<string | null> {
    if (!batch.projectId) return null;
    const affiliate = await readAffiliateSnapshot(tx, { projectId: batch.projectId, occurredAt });
    const effectiveDate = await readOperatingLedgerEffectiveDate(tx, batch.projectId);
    const company = batch.kind === "general"
      ? (batch.companyEntityId ? { kind: "participating_company" as const, id: batch.companyEntityId } : null)
      : await this.resolveSpotMaterialCostBearingCompany(tx, batch.projectId, affiliate.businessPartyVersionId);
    const costCategoryCode: BatchCostCategoryCode = batch.kind === "spot_material" ? "material" : await this.generalCostCategory(tx, batch);
    const input = {
      projectId: batch.projectId,
      sourceType: ACTUAL_PURCHASE_BATCH_SOURCE_TYPE,
      sourceBusinessId: batch.id,
      sourceBusinessCode: `实际采购批次/${batch.supplierName}/${batch.id.slice(0, 8)}`,
      sourceVersion: 1,
      idempotencyKey: `${ACTUAL_PURCHASE_BATCH_SOURCE_TYPE}:${batch.id}:cost`,
      occurredAt,
      confirmedAt: occurredAt,
      confirmedByUserId: actorUserId,
      factKind: "expense" as const,
      operatingLevel: batch.kind === "general" && company ? "participating_company" as const : "project" as const,
      evidenceLevel: "A" as const,
      amountCents,
      currencyCode: "CNY",
      direction: "outflow" as const,
      isBeforeOperatingLedgerEffectiveDate: occurredBeforeEffectiveDate(occurredAt, effectiveDate),
      affiliateAssignmentId: affiliate.assignmentId,
      affiliateBusinessPartyVersionId: affiliate.businessPartyVersionId,
      affiliateNameSnapshot: affiliate.name,
      ...(affiliate.creditCode ? { affiliateCreditCodeSnapshot: affiliate.creditCode } : {}),
      sourceSnapshot: sourceJson({
        formalStatus: "confirmed",
        batchId: batch.id,
        kind: batch.kind,
        procurementId: batch.procurementId,
        procurementVersionId: batch.procurementVersionId,
        supplierName: batch.supplierName,
        totalAmountCents: batch.totalAmountCents.toString(),
        affiliate: { assignmentId: affiliate.assignmentId, businessPartyVersionId: affiliate.businessPartyVersionId, name: affiliate.name, ...(affiliate.creditCode ? { creditCode: affiliate.creditCode } : {}) }
      }),
      basisSnapshot: sourceJson({ authority: "actual_purchase_batch", batchId: batch.id }),
      subjects: company ? { costBearingCompany: company } : {},
      impacts: [
        {
          idempotencyKey: `${ACTUAL_PURCHASE_BATCH_SOURCE_TYPE}:${batch.id}:cost:confirmed_cost`,
          sourceImpactKey: "confirmed_cost",
          impactKind: "confirmed_cost" as const,
          amountCents,
          direction: "increase" as const,
          ...(company ? { subjectRole: "cost_bearing_company" as const, subject: company } : {}),
          costCategoryCode,
          description: "实际采购批次确认采购成本"
        }
      ]
    };
    const result = await this.ledger.appendConfirmedSourceInTransaction(tx, input, actorUserId, "original");
    return result.id;
  }

  private async generalCostCategory(tx: Prisma.TransactionClient, batch: BatchRow): Promise<Exclude<BatchCostCategoryCode, "material">> {
    const procurement = await tx.generalProcurement.findUnique({ where: { id: batch.procurementId }, select: { category: true } });
    const category = procurement?.category ?? "";
    return (BATCH_COST_CATEGORY_BY_PROCUREMENT as Record<string, Exclude<BatchCostCategoryCode, "material">>)[category] ?? "other_project_cost";
  }

  private async resolveBatchCorrectionCeilingInTransaction(
    tx: Prisma.TransactionClient,
    batch: Pick<BatchRow, "kind" | "procurementId" | "procurementVersionId" | "totalAmountCents">
  ): Promise<bigint> {
    let maxCents = batch.totalAmountCents;
    if (
      batch.kind === "spot_material" &&
      batch.procurementVersionId &&
      typeof (tx as { spotProcurementVersion?: { findUnique?: unknown } }).spotProcurementVersion?.findUnique === "function"
    ) {
      const version = await tx.spotProcurementVersion.findUnique({
        where: { id: batch.procurementVersionId },
        select: { totalAmountCents: true }
      });
      if (version?.totalAmountCents != null && version.totalAmountCents > 0n && version.totalAmountCents < maxCents) {
        maxCents = version.totalAmountCents;
      }
    } else if (
      batch.kind === "general" &&
      typeof (tx as { generalProcurement?: { findUnique?: unknown } }).generalProcurement?.findUnique === "function"
    ) {
      const general = await tx.generalProcurement.findUnique({
        where: { id: batch.procurementId },
        select: { requestedAmountCents: true }
      });
      if (general?.requestedAmountCents != null && general.requestedAmountCents > 0n && general.requestedAmountCents < maxCents) {
        maxCents = general.requestedAmountCents;
      }
    }
    return maxCents;
  }

  private async assertCorrectionWithinCeilingInTransaction(
    tx: Prisma.TransactionClient,
    batch: Pick<BatchRow, "kind" | "procurementId" | "procurementVersionId" | "totalAmountCents">,
    correctedTotalAmountCents: bigint
  ): Promise<void> {
    const ceilingCents = await this.resolveBatchCorrectionCeilingInTransaction(tx, batch);
    if (correctedTotalAmountCents > ceilingCents) {
      throw new ConflictException(`更正后实际采购金额不得超过批次批复确认上限 ${formatYuan(ceilingCents)} 元`);
    }
  }

  async requestCorrection(actorUserId: string, batchId: string, input: RequestActualPurchaseBatchCorrectionDto) {
    const correctedTotalAmountCents = parseMoneyCentsInput(input.correctedTotalAmountCents, "更正后实际采购金额", "请填写大于 0 的更正后实际采购金额（元）");
    if (correctedTotalAmountCents <= 0n) throw new BadRequestException("更正后实际采购金额必须大于 0");
    const reason = this.text(input.reason, "更正原因");
    const idempotencyKey = this.text(input.idempotencyKey, "提交防重编号");
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ActualPurchaseBatch" WHERE "id" = ${batchId} FOR UPDATE`);
      const batch = await tx.actualPurchaseBatch.findUnique({ where: { id: batchId } });
      if (!batch) throw new NotFoundException("实际采购批次不存在");
      await this.requireAnyRole(tx, actorUserId, batch.projectId, FINANCE_ROLES, "只有财务人员或综合部主管可以发起实际采购批次更正");
      if (batch.costVersion <= 0) throw new ConflictException("实际采购批次成本尚未确认，请先按首批付款确认成本");
      if (correctedTotalAmountCents === batch.effectiveTotalAmountCents) throw new BadRequestException("更正后金额与原金额相同，无需更正");
      await this.assertCorrectionWithinCeilingInTransaction(tx, batch, correctedTotalAmountCents);
      const fingerprint = this.fingerprint({ kind: "correction", batchId, actorUserId, correctedTotalAmountCents: correctedTotalAmountCents.toString(), reason });
      const existing = await tx.actualPurchaseBatchCorrection.findUnique({ where: { idempotencyKey } });
      if (existing) {
        if (existing.payloadFingerprint !== fingerprint) throw new ConflictException("更正登记幂等键已用于不同请求，请查询原结果");
        return this.correctionView(existing);
      }
      const open = await tx.actualPurchaseBatchCorrection.findFirst({ where: { batchId, status: "pending_confirm" }, select: { id: true } });
      if (open) throw new ConflictException("该实际采购批次已有待财务主管确认的更正");
      const originalSnapshot = { batchId, totalAmountCents: batch.totalAmountCents.toString(), effectiveTotalAmountCents: batch.effectiveTotalAmountCents.toString(), costVersion: batch.costVersion, costFactId: batch.costFactId };
      const correction = await tx.actualPurchaseBatchCorrection.create({
        data: {
          batchId,
          idempotencyKey,
          status: "pending_confirm",
          originalTotalAmountCents: batch.effectiveTotalAmountCents,
          correctedTotalAmountCents,
          correctionDeltaCents: correctedTotalAmountCents - batch.effectiveTotalAmountCents,
          reason,
          originalSnapshot: originalSnapshot as Prisma.InputJsonValue,
          reversalSnapshot: { reversesCostFactId: batch.costFactId, amountCents: batch.effectiveTotalAmountCents.toString() } as Prisma.InputJsonValue,
          correctionSnapshot: { correctedTotalAmountCents: correctedTotalAmountCents.toString() } as Prisma.InputJsonValue,
          requestedByUserId: actorUserId,
          payloadFingerprint: fingerprint
        }
      });
      const position = await tx.position.findUnique({ where: { key: "finance_director" }, select: { id: true } });
      const financeDirectors = position
        ? await tx.userPosition.findMany({ where: { positionId: position.id, projectId: null }, select: { userId: true } })
        : [];
      const activeRecipients = financeDirectors.length
        ? await tx.user.findMany({ where: { id: { in: financeDirectors.map((row) => row.userId) }, isActive: true }, select: { id: true } })
        : [];
      const round = await tx.approvalInstance.create({
        data: {
          flowType: "actual_purchase_batch_correction.confirm",
          businessType: "actual_purchase_batch_correction",
          businessId: correction.id,
          status: "in_progress",
          currentNodeIndex: 0,
          applicantUserId: actorUserId,
          frozenNodes: [{ name: "财务主管确认实际采购更正", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" }] as unknown as Prisma.InputJsonValue
        }
      });
      await this.notifications?.queueCorrectionInTransaction(tx, {
        roundId: round.id,
        batchId,
        correctionId: correction.id,
        supplierName: batch.supplierName,
        originalTotalAmountCents: batch.effectiveTotalAmountCents.toString(),
        correctedTotalAmountCents: correctedTotalAmountCents.toString(),
        reason,
        actorUserId,
        recipientIds: activeRecipients.map((row) => row.id)
      });
      await this.audit.record(tx, { actorUserId, action: "actual_purchase_batch.correction.request", businessType: "actual_purchase_batch", businessId: batchId, metadata: { correctionId: correction.id, approvalInstanceId: round.id, originalTotalAmountCents: batch.effectiveTotalAmountCents.toString(), correctedTotalAmountCents: correctedTotalAmountCents.toString(), reason, correctionRecipients: activeRecipients.length } });
      return this.correctionView(correction);
    });
    void this.notifications?.dispatchQueued().catch(() => undefined);
    return result;
  }

  async confirmCorrection(actorUserId: string, batchId: string, correctionId: string, input: ConfirmActualPurchaseBatchCorrectionDto) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ActualPurchaseBatch" WHERE "id" = ${batchId} FOR UPDATE`);
      const batch = await tx.actualPurchaseBatch.findUnique({ where: { id: batchId } });
      if (!batch) throw new NotFoundException("实际采购批次不存在");
      const roles = await this.requireAnyRole(tx, actorUserId, batch.projectId, ["finance_director"], "只有财务主管可以确认实际采购批次更正");
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ActualPurchaseBatchCorrection" WHERE "id" = ${correctionId} FOR UPDATE`);
      const correction = await tx.actualPurchaseBatchCorrection.findUnique({ where: { id: correctionId } });
      if (!correction || correction.batchId !== batchId) throw new NotFoundException("实际采购批次更正不存在");
      const confirmationKey = this.text(input.confirmationKey, "确认凭据");
      if (correction.status === "confirmed") {
        if (correction.confirmationKey !== confirmationKey) throw new ConflictException("该更正已由其他确认键确认，请刷新后核对");
        return this.correctionView(correction);
      }
      if (correction.status !== "pending_confirm") {
        throw new ConflictException("该更正已处理或状态已变化，请刷新后核对");
      }
      if (correction.originalTotalAmountCents !== batch.effectiveTotalAmountCents) {
        throw new ConflictException("批次有效金额已变化，当前更正已失效，请重新发起");
      }
      if (correction.correctionDeltaCents !== correction.correctedTotalAmountCents - batch.effectiveTotalAmountCents) {
        throw new ConflictException("更正差额快照已变化，请重新发起");
      }
      await this.assertCorrectionWithinCeilingInTransaction(tx, batch, correction.correctedTotalAmountCents);
      const duplicate = await tx.actualPurchaseBatchCorrection.findUnique({ where: { confirmationKey } });
      if (duplicate) throw new ConflictException("确认键已用于其他更正，请刷新后核对");
      const selfReview = correction.requestedByUserId === actorUserId;
      let selfReviewMetadata: Record<string, unknown> | undefined;
      if (selfReview) {
        if (!this.optional(input.selfReviewReason)) throw new BadRequestException("本人发起并确认更正时必须填写自审原因");
        const selfReviewResult = await confirmApprovalSelfReview({
          applicantUserId: correction.requestedByUserId,
          actorUserId,
          actorRoleKeys: roles,
          approvedRoleKey: "finance_director",
          representedUserId: actorUserId,
          viaAssignment: false,
          originatorUserIds: [correction.requestedByUserId],
          selfReviewReason: input.selfReviewReason ?? undefined,
          confirmationPassword: input.confirmationPassword ?? undefined,
          confirmPassword: (password) => this.auth.confirmPassword(actorUserId, password, tx)
        });
        selfReviewMetadata = selfReviewResult.metadata;
      } else {
        const password = this.text(input.confirmationPassword, "当前登录密码");
        await this.auth.confirmPassword(actorUserId, password, tx);
      }
      const signature = await snapshotApprovalSignature(tx, actorUserId, { required: true });
      const confirmedAt = new Date();
      const delta = correction.correctionDeltaCents;
      const factId = await this.appendBatchCorrectionFactInTransaction(tx, batch, correction.id, delta, actorUserId, confirmedAt);
      const reviewNote = this.optional(input.reviewNote);
      const updated = await tx.actualPurchaseBatchCorrection.update({
        where: { id: correction.id },
        data: { status: "confirmed", confirmedByUserId: actorUserId, confirmedAt, confirmationKey, selfReviewReason: this.optional(input.selfReviewReason), reviewNote }
      });
      const openRounds = typeof tx.approvalInstance?.findMany === "function"
        ? await tx.approvalInstance.findMany({
            where: { businessType: "actual_purchase_batch_correction", businessId: correction.id, status: { in: ["in_progress", "approval_pending"] } },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: { id: true }
          })
        : [];
      if (openRounds.length && typeof tx.approvalActionLog?.create === "function") {
        for (const round of openRounds) {
          await tx.approvalActionLog.create({
            data: await withApprovalIdentity(
              tx,
              {
                approvalInstanceId: round.id,
                action: "approve",
                actorUserId,
                representedUserId: actorUserId,
                approvedRoleKey: "finance_director",
                comment: reviewNote ?? undefined,
                signatureFileIdSnapshot: signature.fileId,
                signatureSha256Snapshot: signature.sha256,
                signatureVersionIdSnapshot: signature.versionId,
                metadata: {
                  nodeIndex: 0,
                  nodeName: "财务主管确认实际采购更正",
                  ...(selfReviewMetadata ?? {})
                } as Prisma.InputJsonValue
              },
              signature
            )
          });
        }
      }
      await tx.approvalInstance.updateMany({
        where: { businessType: "actual_purchase_batch_correction", businessId: correction.id, status: { in: ["in_progress", "approval_pending"] } },
        data: { status: "approved", currentNodeIndex: 1, frozenNodes: [{ name: "财务主管确认实际采购更正", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: ["finance_director"], protocolVersion: 1, executionMode: "serial" }] as unknown as Prisma.InputJsonValue }
      });
      await tx.actualPurchaseBatch.update({
        where: { id: batch.id },
        data: { effectiveTotalAmountCents: correction.correctedTotalAmountCents, costVersion: batch.costVersion + 1, costConfirmedAt: confirmedAt, costConfirmedByUserId: actorUserId, ...(factId ? { costFactId: batch.costFactId ?? factId } : {}) }
      });
      await this.audit.record(tx, { actorUserId, action: "actual_purchase_batch.correction.confirm", businessType: "actual_purchase_batch", businessId: batch.id, metadata: { correctionId: correction.id, originalTotalAmountCents: correction.originalTotalAmountCents.toString(), correctedTotalAmountCents: correction.correctedTotalAmountCents.toString(), deltaCents: delta.toString(), roles: roles.join(","), selfReview } });
      return this.correctionView(updated);
    });
  }

  async withdrawCorrectionById(
    actorUserId: string,
    correctionId: string,
    input: WithdrawActualPurchaseBatchCorrectionDto = {}
  ) {
    const correction = await this.prisma.actualPurchaseBatchCorrection.findUnique({
      where: { id: correctionId },
      select: { batchId: true }
    });
    if (!correction) {
      throw new NotFoundException("实际采购批次更正不存在");
    }
    return this.withdrawCorrection(actorUserId, correction.batchId, correctionId, input);
  }

  async withdrawCorrection(
    actorUserId: string,
    batchId: string,
    correctionId: string,
    input: WithdrawActualPurchaseBatchCorrectionDto = {}
  ) {
    const reason = this.optional(input?.reason);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ActualPurchaseBatch" WHERE "id" = ${batchId} FOR UPDATE`);
      const batch = await tx.actualPurchaseBatch.findUnique({ where: { id: batchId } });
      if (!batch) throw new NotFoundException("实际采购批次不存在");
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ActualPurchaseBatchCorrection" WHERE "id" = ${correctionId} FOR UPDATE`);
      const correction = await tx.actualPurchaseBatchCorrection.findUnique({ where: { id: correctionId } });
      if (!correction || correction.batchId !== batchId) {
        throw new NotFoundException("实际采购批次更正不存在");
      }
      if (correction.status !== "pending_confirm") {
        throw new ConflictException("该更正申请当前不在待确认状态，不可撤回");
      }
      if (correction.requestedByUserId !== actorUserId) {
        throw new ForbiddenException("只有发起人可以撤回实际采购批次更正");
      }
      const round = await tx.approvalInstance.findFirst({
        where: {
          businessType: "actual_purchase_batch_correction",
          businessId: correction.id,
          status: { in: ["in_progress", "approval_pending"] }
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      });
      if (round) {
        await assertCanWithdrawApprovalInstanceBeforeFirstApproval(tx, round);
        await tx.approvalInstance.update({
          where: { id: round.id },
          data: { status: "withdrawn" }
        });
        await tx.approvalActionLog.create({
          data: {
            approvalInstanceId: round.id,
            actorUserId,
            action: "withdraw",
            comment: reason,
            metadata: { nodeIndex: 0 } as Prisma.InputJsonValue
          }
        });
      }
      // Keep non-status fields untouched during pending_confirm -> draft per DB trigger jg_actual_purchase_batch_correction_guard.
      const updated = await tx.actualPurchaseBatchCorrection.update({
        where: { id: correction.id },
        data: { status: "draft" }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "actual_purchase_batch.correction.withdraw",
        businessType: "actual_purchase_batch",
        businessId: batch.id,
        metadata: {
          correctionId: correction.id,
          approvalInstanceId: round?.id ?? null,
          reason
        }
      });
      return this.correctionView(updated, {
        approvalInstanceId: null,
        canWithdrawApproval: false,
        canEditDraft: true,
        canResubmit: true,
        canAbandonDraft: true
      });
    });
  }

  async updateCorrectionDraft(
    actorUserId: string,
    batchId: string,
    correctionId: string,
    input: UpdateActualPurchaseBatchCorrectionDraftDto
  ) {
    const correctedTotalAmountCents = parseMoneyCentsInput(
      input.correctedTotalAmountCents,
      "更正后实际采购金额",
      "请填写大于 0 的更正后实际采购金额（元）"
    );
    if (correctedTotalAmountCents <= 0n) {
      throw new BadRequestException("更正后实际采购金额必须大于 0");
    }
    const reason = this.text(input.reason, "更正原因");
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ActualPurchaseBatch" WHERE "id" = ${batchId} FOR UPDATE`);
      const batch = await tx.actualPurchaseBatch.findUnique({ where: { id: batchId } });
      if (!batch) throw new NotFoundException("实际采购批次不存在");
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ActualPurchaseBatchCorrection" WHERE "id" = ${correctionId} FOR UPDATE`);
      const correction = await tx.actualPurchaseBatchCorrection.findUnique({ where: { id: correctionId } });
      if (!correction || correction.batchId !== batchId) {
        throw new NotFoundException("实际采购批次更正不存在");
      }
      if (correction.status !== "draft") {
        throw new ConflictException("只有草稿状态的更正申请可以编辑");
      }
      if (correction.requestedByUserId !== actorUserId) {
        throw new ForbiddenException("只有发起人可以编辑实际采购批次更正草稿");
      }
      await this.requireAnyRole(
        tx,
        actorUserId,
        batch.projectId,
        FINANCE_ROLES,
        "只有财务人员或综合部主管可以编辑实际采购批次更正草稿"
      );
      if (batch.costVersion <= 0) throw new ConflictException("实际采购批次成本尚未确认，请先按首批付款确认成本");
      if (correctedTotalAmountCents === batch.effectiveTotalAmountCents) {
        throw new BadRequestException("更正后金额与原金额相同，无需更正");
      }
      await this.assertCorrectionWithinCeilingInTransaction(tx, batch, correctedTotalAmountCents);
      const originalSnapshot = {
        batchId,
        totalAmountCents: batch.totalAmountCents.toString(),
        effectiveTotalAmountCents: batch.effectiveTotalAmountCents.toString(),
        costVersion: batch.costVersion,
        costFactId: batch.costFactId
      };
      const fingerprint = this.fingerprint({
        kind: "correction",
        batchId,
        actorUserId,
        correctedTotalAmountCents: correctedTotalAmountCents.toString(),
        reason
      });
      const updated = await tx.actualPurchaseBatchCorrection.update({
        where: { id: correction.id },
        data: {
          originalTotalAmountCents: batch.effectiveTotalAmountCents,
          correctedTotalAmountCents,
          correctionDeltaCents: correctedTotalAmountCents - batch.effectiveTotalAmountCents,
          reason,
          originalSnapshot: originalSnapshot as Prisma.InputJsonValue,
          reversalSnapshot: {
            reversesCostFactId: batch.costFactId,
            amountCents: batch.effectiveTotalAmountCents.toString()
          } as Prisma.InputJsonValue,
          correctionSnapshot: {
            correctedTotalAmountCents: correctedTotalAmountCents.toString()
          } as Prisma.InputJsonValue,
          payloadFingerprint: fingerprint
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "actual_purchase_batch.correction.draft_update",
        businessType: "actual_purchase_batch",
        businessId: batch.id,
        metadata: {
          correctionId: correction.id,
          originalTotalAmountCents: batch.effectiveTotalAmountCents.toString(),
          correctedTotalAmountCents: correctedTotalAmountCents.toString(),
          reason
        }
      });
      return this.correctionView(updated, {
        approvalInstanceId: null,
        canWithdrawApproval: false,
        canEditDraft: true,
        canResubmit: true,
        canAbandonDraft: true
      });
    });
  }

  async resubmitCorrection(
    actorUserId: string,
    batchId: string,
    correctionId: string,
    input: ResubmitActualPurchaseBatchCorrectionDto = {}
  ) {
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ActualPurchaseBatch" WHERE "id" = ${batchId} FOR UPDATE`);
      const batch = await tx.actualPurchaseBatch.findUnique({ where: { id: batchId } });
      if (!batch) throw new NotFoundException("实际采购批次不存在");
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ActualPurchaseBatchCorrection" WHERE "id" = ${correctionId} FOR UPDATE`);
      const correction = await tx.actualPurchaseBatchCorrection.findUnique({ where: { id: correctionId } });
      if (!correction || correction.batchId !== batchId) {
        throw new NotFoundException("实际采购批次更正不存在");
      }
      if (correction.status !== "draft") {
        throw new ConflictException("只有草稿状态的更正申请可以重新提交");
      }
      if (correction.requestedByUserId !== actorUserId) {
        throw new ForbiddenException("只有发起人可以重新提交实际采购批次更正");
      }
      await this.requireAnyRole(
        tx,
        actorUserId,
        batch.projectId,
        FINANCE_ROLES,
        "只有财务人员或综合部主管可以重新提交实际采购批次更正"
      );
      if (batch.costVersion <= 0) throw new ConflictException("实际采购批次成本尚未确认，请先按首批付款确认成本");
      const open = await tx.actualPurchaseBatchCorrection.findFirst({
        where: { batchId, status: "pending_confirm", id: { not: correction.id } },
        select: { id: true }
      });
      if (open) throw new ConflictException("该实际采购批次已有待财务主管确认的更正");

      const correctedTotalAmountCents =
        input.correctedTotalAmountCents !== undefined
          ? parseMoneyCentsInput(
              input.correctedTotalAmountCents,
              "更正后实际采购金额",
              "请填写大于 0 的更正后实际采购金额（元）"
            )
          : correction.correctedTotalAmountCents;
      if (correctedTotalAmountCents <= 0n) {
        throw new BadRequestException("更正后实际采购金额必须大于 0");
      }
      const reason = input.reason !== undefined ? this.text(input.reason, "更正原因") : correction.reason;
      if (correctedTotalAmountCents === batch.effectiveTotalAmountCents) {
        throw new BadRequestException("更正后金额与原金额相同，无需更正");
      }
      await this.assertCorrectionWithinCeilingInTransaction(tx, batch, correctedTotalAmountCents);

      const originalSnapshot = {
        batchId,
        totalAmountCents: batch.totalAmountCents.toString(),
        effectiveTotalAmountCents: batch.effectiveTotalAmountCents.toString(),
        costVersion: batch.costVersion,
        costFactId: batch.costFactId
      };
      const fingerprint = this.fingerprint({
        kind: "correction",
        batchId,
        actorUserId,
        correctedTotalAmountCents: correctedTotalAmountCents.toString(),
        reason
      });
      const updated = await tx.actualPurchaseBatchCorrection.update({
        where: { id: correction.id },
        data: {
          status: "pending_confirm",
          originalTotalAmountCents: batch.effectiveTotalAmountCents,
          correctedTotalAmountCents,
          correctionDeltaCents: correctedTotalAmountCents - batch.effectiveTotalAmountCents,
          reason,
          originalSnapshot: originalSnapshot as Prisma.InputJsonValue,
          reversalSnapshot: {
            reversesCostFactId: batch.costFactId,
            amountCents: batch.effectiveTotalAmountCents.toString()
          } as Prisma.InputJsonValue,
          correctionSnapshot: {
            correctedTotalAmountCents: correctedTotalAmountCents.toString()
          } as Prisma.InputJsonValue,
          payloadFingerprint: fingerprint
        }
      });

      const position = await tx.position.findUnique({ where: { key: "finance_director" }, select: { id: true } });
      const financeDirectors = position
        ? await tx.userPosition.findMany({ where: { positionId: position.id, projectId: null }, select: { userId: true } })
        : [];
      const activeRecipients = financeDirectors.length
        ? await tx.user.findMany({
            where: { id: { in: financeDirectors.map((row) => row.userId) }, isActive: true },
            select: { id: true }
          })
        : [];
      const round = await tx.approvalInstance.create({
        data: {
          flowType: "actual_purchase_batch_correction.confirm",
          businessType: "actual_purchase_batch_correction",
          businessId: correction.id,
          status: "in_progress",
          currentNodeIndex: 0,
          applicantUserId: actorUserId,
          frozenNodes: [
            {
              name: "财务主管确认实际采购更正",
              mode: "any",
              roleKeys: ["finance_director"],
              approvedRoleKeys: [],
              protocolVersion: 1,
              executionMode: "serial"
            }
          ] as unknown as Prisma.InputJsonValue
        }
      });
      await this.notifications?.queueCorrectionInTransaction(tx, {
        roundId: round.id,
        batchId,
        correctionId: correction.id,
        supplierName: batch.supplierName,
        originalTotalAmountCents: batch.effectiveTotalAmountCents.toString(),
        correctedTotalAmountCents: correctedTotalAmountCents.toString(),
        reason,
        actorUserId,
        recipientIds: activeRecipients.map((row) => row.id)
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "actual_purchase_batch.correction.resubmit",
        businessType: "actual_purchase_batch",
        businessId: batch.id,
        metadata: {
          correctionId: correction.id,
          approvalInstanceId: round.id,
          originalTotalAmountCents: batch.effectiveTotalAmountCents.toString(),
          correctedTotalAmountCents: correctedTotalAmountCents.toString(),
          reason,
          correctionRecipients: activeRecipients.length
        }
      });
      return this.correctionView(updated, {
        approvalInstanceId: round.id,
        canWithdrawApproval: true,
        canEditDraft: false,
        canResubmit: false,
        canAbandonDraft: false
      });
    });
    void this.notifications?.dispatchQueued().catch(() => undefined);
    return result;
  }

  async abandonCorrection(
    actorUserId: string,
    batchId: string,
    correctionId: string,
    input: AbandonActualPurchaseBatchCorrectionDto = {}
  ) {
    const reason = this.optional(input?.reason);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ActualPurchaseBatch" WHERE "id" = ${batchId} FOR UPDATE`);
      const batch = await tx.actualPurchaseBatch.findUnique({ where: { id: batchId } });
      if (!batch) throw new NotFoundException("实际采购批次不存在");
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ActualPurchaseBatchCorrection" WHERE "id" = ${correctionId} FOR UPDATE`);
      const correction = await tx.actualPurchaseBatchCorrection.findUnique({ where: { id: correctionId } });
      if (!correction || correction.batchId !== batchId) {
        throw new NotFoundException("实际采购批次更正不存在");
      }
      if (correction.status !== "draft") {
        throw new ConflictException("只有草稿状态的更正申请可以放弃");
      }
      if (correction.requestedByUserId !== actorUserId) {
        throw new ForbiddenException("只有发起人可以放弃实际采购批次更正草稿");
      }
      const updated = await tx.actualPurchaseBatchCorrection.update({
        where: { id: correction.id },
        data: { status: "abandoned" }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "actual_purchase_batch.correction.abandon",
        businessType: "actual_purchase_batch",
        businessId: batch.id,
        metadata: {
          correctionId: correction.id,
          reason
        }
      });
      return this.correctionView(updated, {
        approvalInstanceId: null,
        canWithdrawApproval: false,
        canEditDraft: false,
        canResubmit: false,
        canAbandonDraft: false
      });
    });
  }

  private async appendBatchCorrectionFactInTransaction(tx: Prisma.TransactionClient, batch: BatchRow, correctionId: string, deltaCents: bigint, actorUserId: string, confirmedAt: Date): Promise<string | null> {
    if (!batch.projectId || !batch.costFactId) return null;
    const affiliate = await readAffiliateSnapshot(tx, { projectId: batch.projectId, occurredAt: confirmedAt });
    const effectiveDate = await readOperatingLedgerEffectiveDate(tx, batch.projectId);
    const company = batch.kind === "general"
      ? (batch.companyEntityId ? { kind: "participating_company" as const, id: batch.companyEntityId } : null)
      : await this.resolveSpotMaterialCostBearingCompany(tx, batch.projectId, affiliate.businessPartyVersionId);
    const costCategoryCode: BatchCostCategoryCode = batch.kind === "spot_material" ? "material" : await this.generalCostCategory(tx, batch);
    const amountCents = deltaCents < 0n ? -deltaCents : deltaCents;
    const direction = deltaCents < 0n ? "inflow" as const : "outflow" as const;
    const impactDirection = deltaCents < 0n ? "decrease" as const : "increase" as const;
    const input = {
      projectId: batch.projectId,
      sourceType: ACTUAL_PURCHASE_BATCH_SOURCE_TYPE,
      sourceBusinessId: `${batch.id}:correction:${correctionId}`,
      sourceBusinessCode: `实际采购批次更正/${batch.supplierName}/${correctionId.slice(0, 8)}`,
      sourceVersion: 2,
      idempotencyKey: `${ACTUAL_PURCHASE_BATCH_SOURCE_TYPE}:${correctionId}:correction`,
      adjustsFactId: batch.costFactId,
      occurredAt: confirmedAt,
      confirmedAt,
      confirmedByUserId: actorUserId,
      factKind: "expense" as const,
      operatingLevel: batch.kind === "general" && company ? "participating_company" as const : "project" as const,
      evidenceLevel: "A" as const,
      amountCents,
      currencyCode: "CNY",
      direction,
      isBeforeOperatingLedgerEffectiveDate: occurredBeforeEffectiveDate(confirmedAt, effectiveDate),
      affiliateAssignmentId: affiliate.assignmentId,
      affiliateBusinessPartyVersionId: affiliate.businessPartyVersionId,
      affiliateNameSnapshot: affiliate.name,
      ...(affiliate.creditCode ? { affiliateCreditCodeSnapshot: affiliate.creditCode } : {}),
      sourceSnapshot: sourceJson({
        formalStatus: "confirmed",
        batchId: batch.id,
        correctionId,
        originalOperatingFactId: batch.costFactId,
        deltaCents: deltaCents.toString()
      }),
      basisSnapshot: sourceJson({ authority: "actual_purchase_batch_correction", batchId: batch.id, correctionId }),
      subjects: company ? { costBearingCompany: company } : {},
      impacts: [
        {
          idempotencyKey: `${ACTUAL_PURCHASE_BATCH_SOURCE_TYPE}:${correctionId}:correction:confirmed_cost`,
          sourceImpactKey: "confirmed_cost",
          impactKind: "confirmed_cost" as const,
          amountCents,
          direction: impactDirection,
          ...(company ? { subjectRole: "cost_bearing_company" as const, subject: company } : {}),
          costCategoryCode,
          description: deltaCents < 0n ? "实际采购批次更正调减采购成本" : "实际采购批次更正调增采购成本"
        }
      ]
    };
    const result = await this.ledger.appendConfirmedSourceInTransaction(tx, input, actorUserId, "correction");
    return result.id;
  }

  async createSpotPayment(actorUserId: string, batchId: string, input: CreateBatchSpotPaymentDto) {
    const requestedAmountCents = parseMoneyCentsInput(input.requestedAmountCents, "本次付款申请金额", "请填写大于 0 的本次付款申请金额（元）");
    if (requestedAmountCents <= 0n) throw new BadRequestException("本次付款申请金额必须大于 0");
    return this.prisma.$transaction(async (tx) => {
      const hasLinkCheck =
        typeof (tx as { expenseClaimProcurementLink?: { findFirst?: unknown } }).expenseClaimProcurementLink?.findFirst === "function";
      const batchPreRead = hasLinkCheck
        ? await tx.actualPurchaseBatch.findUnique({
            where: { id: batchId },
            select: { kind: true, procurementId: true }
          })
        : null;
      if (batchPreRead?.kind === "spot_material") {
        await lockProcurementsInCanonicalOrder(tx, "spot_material", [batchPreRead.procurementId]);
      }
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ActualPurchaseBatch" WHERE "id" = ${batchId} FOR UPDATE`);
      const batch = await tx.actualPurchaseBatch.findUnique({ where: { id: batchId } });
      if (!batch) throw new NotFoundException("实际采购批次不存在");
      if (batch.kind !== "spot_material") throw new ConflictException("综合采购批次请从报销/付款入口发起");
      if (batchPreRead && batchPreRead.procurementId !== batch.procurementId) {
        throw new ConflictException("采购批次关联的采购单已变化，请刷新后重试");
      }
      if (hasLinkCheck) {
        await assertProcurementFreeOfActiveReimbursementLinks(tx, {
          kind: "spot_material",
          procurementId: batch.procurementId,
          actionLabel: "发起零星采购付款"
        });
      }
      const { procurement, version } = await this.loadSpotProcurement(tx, batch.procurementId);
      const roles = await this.requireAnyRole(tx, actorUserId, procurement.projectId, ["material_staff", "material_director"], "只有项目物资员或物资部主管可以发起采购付款");
      if (actorUserId !== version.handlerUserId && !roles.includes("material_director")) throw new ForbiddenException("只有采购经办人或物资部主管可以发起采购付款");
      const capacity = await this.calculateCapacity(tx, batchId);
      assertActualPurchaseBatchCommitment(capacity, requestedAmountCents);
      if (new Set(input.paymentMethods).size !== input.paymentMethods.length) throw new BadRequestException("拟付款方式不能重复");
      if (input.channels.filter((channel) => channel.isPrimary).length !== 1) throw new BadRequestException("必须且只能选择一个主收款渠道");
      const payeeName = input.paymentType === "handler_reimbursement" ? this.text((await tx.user.findUnique({ where: { id: actorUserId }, select: { name: true } }))?.name, "采购经办人姓名") : this.text(input.payeeName, "收款对象");
      const merchantPayeeMismatchNote = input.paymentType === "handler_reimbursement" ? "经办人垫付后报回" : batch.supplierName === payeeName ? null : this.text(input.merchantPayeeMismatchNote, "实际商户与收款对象不一致说明");
      const primary = input.channels.find((channel) => channel.isPrimary)!;
      if (!input.paymentMethods.includes(primary.channelType)) throw new BadRequestException("主收款渠道必须属于已选择的拟付款方式");
      const merchant = batch.supplierName;
      const { code } = await this.nextSpotPaymentCode(tx, procurement.code, version.versionNo, procurement.id);
      const payment = await tx.spotProcurementPayment.create({
        data: {
          projectId: procurement.projectId,
          procurementId: procurement.id,
          procurementVersionId: version.id,
          actualPurchaseBatchId: batch.id,
          code,
          status: "draft",
          settlementAmountCents: requestedAmountCents,
          supplierBalanceAmountCents: 0n,
          companyPaymentAmountCents: requestedAmountCents,
          paidAmountCents: 0n,
          executedSupplierBalanceAmountCents: 0n,
          canceledAmountCents: 0n,
          canceledCompanyPaymentAmountCents: 0n,
          canceledSupplierBalanceAmountCents: 0n,
          paymentPath: input.paymentType === "company_direct" ? "supplier_direct" : "handler_reimbursement",
          paymentMethod: primary.channelType,
          paymentType: input.paymentType,
          merchantNameSnapshot: merchant,
          merchantPayeeMismatchNote,
          payeeNameSnapshot: payeeName,
          payeeAccountNameSnapshot: this.optional(primary.accountName),
          payeeBankNameSnapshot: this.optional(primary.bankName),
          payeeBankAccountSnapshot: this.optional(primary.accountNumber),
          approvalAmountCents: requestedAmountCents,
          handlerUserId: version.handlerUserId,
          createdByUserId: actorUserId,
          draftOrigin: "actual_purchase_batch",
          paymentNote: null
        }
      });
      const channels = [];
      for (const [index, channel] of input.channels.entries()) {
        channels.push(await tx.spotProcurementPaymentChannel.create({
          data: {
            paymentId: payment.id,
            sortOrder: index + 1,
            channelType: channel.channelType,
            accountNameSnapshot: this.optional(channel.accountName),
            accountNumberSnapshot: this.optional(channel.accountNumber),
            bankNameSnapshot: this.optional(channel.bankName),
            channelNote: this.optional(channel.note),
            isPrimary: channel.isPrimary
          }
        }));
      }
      await tx.spotProcurementPaymentMethodOption.createMany({
        data: input.paymentMethods.map((paymentMethod, index) => ({ paymentId: payment.id, paymentMethod, sortOrder: index + 1 }))
      });
      await tx.spotProcurementPayment.update({ where: { id: payment.id }, data: { primaryPaymentChannelId: channels.find((channel) => channel.isPrimary)?.id ?? null } });
      await this.audit.record(tx, { actorUserId, action: "actual_purchase_batch.spot_payment.create", businessType: "actual_purchase_batch", businessId: batch.id, metadata: { paymentId: payment.id, code, requestedAmountCents: requestedAmountCents.toString(), batchTotalAmountCents: batch.effectiveTotalAmountCents.toString() } });
      return { id: payment.id, code, status: "draft", batchId: batch.id, requestedAmountCents: moneyCentsToApi(requestedAmountCents), settlementAmountCents: moneyCentsToApi(payment.settlementAmountCents) };
    });
  }

  private async nextSpotPaymentCode(tx: Prisma.TransactionClient, procurementCode: string, versionNo: number, procurementId: string) {
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "SpotProcurement" WHERE "id" = ${procurementId} FOR UPDATE`);
    const prefix = `${procurementCode}-V${versionNo}-P`;
    const rows = await tx.spotProcurementPayment.findMany({ where: { procurementId }, select: { code: true } });
    let highest = 0;
    for (const row of rows) {
      if (!row.code.startsWith(prefix)) continue;
      const suffix = row.code.slice(prefix.length);
      if (!/^\d+$/u.test(suffix)) continue;
      highest = Math.max(highest, Number(suffix));
    }
    return { code: `${prefix}${String(highest + 1).padStart(3, "0")}` };
  }

  async recordRefund(actorUserId: string, batchId: string, input: RecordActualPurchaseBatchRefundDto) {
    const amountCents = parseMoneyCentsInput(input.amountCents, "退款金额", "请填写大于 0 的退款金额（元）");
    if (amountCents <= 0n) throw new BadRequestException("退款金额必须大于 0");
    const reason = this.text(input.reason, "退款原因");
    const idempotencyKey = this.text(input.idempotencyKey, "提交防重编号");
    const receivedAt = requiredPastChinaDate(input.receivedAt, "退款到账日期");
    return this.prisma.$transaction(async (tx) => {
      // 1. Lightweight unlocked pre-reads: authorize actor, verify batch scope, and resolve immutable execution parent FK.
      const preBatch = await tx.actualPurchaseBatch.findUnique({
        where: { id: batchId },
        select: { id: true, projectId: true }
      });
      if (!preBatch) throw new NotFoundException("实际采购批次不存在");
      const actorRoles = await this.requireAnyRole(tx, actorUserId, preBatch.projectId, FINANCE_ROLES, "只有财务人员或综合部主管可以登记实际收到的退款");
      if (!preBatch.projectId) throw new ConflictException("公司日常采购批次退款需由财务在资金账户登记后处理");

      const preExecution = input.executionType === "spot_procurement_payment_execution"
        ? await tx.spotProcurementPaymentExecution.findFirst({ where: { id: input.executionId, voidedAt: null }, select: { id: true, paymentId: true } })
        : await tx.expenseClaimPaymentExecution.findFirst({ where: { id: input.executionId }, select: { id: true, expenseClaimId: true } });
      if (!preExecution) throw new NotFoundException("待退款的实付记录不存在");

      // 2. Canonical lock order shared with SpotProcurementPaymentService / ExpenseClaimService:
      //    Parent (SpotProcurementPayment | ExpenseClaim) FOR UPDATE -> ActualPurchaseBatch FOR UPDATE -> Execution FOR UPDATE.
      const parentPaymentId = input.executionType === "spot_procurement_payment_execution"
        ? (preExecution as { paymentId: string }).paymentId
        : null;
      const parentClaimId = input.executionType === "expense_claim_payment_execution"
        ? (preExecution as { expenseClaimId: string }).expenseClaimId
        : null;
      if (parentPaymentId !== null) {
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "SpotProcurementPayment" WHERE "id" = ${parentPaymentId} FOR UPDATE`);
      } else {
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ExpenseClaim" WHERE "id" = ${parentClaimId} FOR UPDATE`);
      }
      await this.lockBatchInTransaction(tx, batchId);
      if (input.executionType === "spot_procurement_payment_execution") {
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "SpotProcurementPaymentExecution" WHERE "id" = ${input.executionId} AND "voidedAt" IS NULL FOR UPDATE`);
      } else {
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ExpenseClaimPaymentExecution" WHERE "id" = ${input.executionId} FOR UPDATE`);
      }

      // 3. Re-read & re-verify batch, execution, parent binding, and parent statuses strictly under locks.
      const batch = await tx.actualPurchaseBatch.findUnique({ where: { id: batchId } });
      if (!batch) throw new NotFoundException("实际采购批次不存在");
      if (!batch.projectId) throw new ConflictException("公司日常采购批次退款需由财务在资金账户登记后处理");

      const execution = input.executionType === "spot_procurement_payment_execution"
        ? await tx.spotProcurementPaymentExecution.findFirst({ where: { id: input.executionId, voidedAt: null }, select: { id: true, paymentId: true, amountCents: true, paidAt: true } })
        : await tx.expenseClaimPaymentExecution.findFirst({ where: { id: input.executionId }, select: { id: true, expenseClaimId: true, amountCents: true, paidAt: true, status: true } });
      if (!execution) throw new NotFoundException("待退款的实付记录不存在");
      if (
        input.executionType === "expense_claim_payment_execution" &&
        (execution as { status?: string }).status === "reversed"
      ) {
        throw new ConflictException("该笔实付已冲销作废，不能登记退款");
      }
      if (parentPaymentId !== null && (execution as { paymentId: string }).paymentId !== parentPaymentId) {
        throw new ConflictException("待退款实付记录关联的付款单已变化，请刷新后重试");
      }
      if (parentClaimId !== null && (execution as { expenseClaimId: string }).expenseClaimId !== parentClaimId) {
        throw new ConflictException("待退款实付记录关联的报销单已变化，请刷新后重试");
      }
      const spotPayment = input.executionType === "spot_procurement_payment_execution"
        ? await tx.spotProcurementPayment.findUnique({
            where: { id: (execution as { paymentId: string }).paymentId },
            select: {
              id: true,
              actualPurchaseBatchId: true,
              status: true,
              companyPaymentAmountCents: true,
              canceledCompanyPaymentAmountCents: true,
              paidAmountCents: true,
              supplierBalanceAmountCents: true,
              canceledSupplierBalanceAmountCents: true,
              executedSupplierBalanceAmountCents: true
            }
          })
        : null;
      const expenseClaim = input.executionType === "expense_claim_payment_execution"
        ? await tx.expenseClaim.findUnique({
            where: { id: (execution as { expenseClaimId: string }).expenseClaimId },
            select: {
              id: true,
              actualPurchaseBatchId: true,
              status: true,
              companyPayableAmountCents: true,
              requestedAmountCents: true,
              fundedAmountCents: true
            }
          })
        : null;
      const belongsToBatch = input.executionType === "spot_procurement_payment_execution"
        ? spotPayment?.actualPurchaseBatchId === batchId
        : expenseClaim?.actualPurchaseBatchId === batchId;
      if (!belongsToBatch) throw new NotFoundException("待退款的实付记录不属于该实际采购批次");
      if (spotPayment && typeof spotPayment.status === "string" && !["approved_pending_payment", "partially_paid", "paid", "settled"].includes(spotPayment.status)) {
        throw new ConflictException("当前零采付款单状态不允许登记实际退款");
      }
      if (expenseClaim && typeof expenseClaim.status === "string" && !["approved_pending_payment", "partially_paid", "paid"].includes(expenseClaim.status)) {
        throw new ConflictException("当前费用报销单状态不允许登记实际退款");
      }
      try {
        assertRefundNotBeforePaymentChinaDate(receivedAt, execution.paidAt);
      } catch (error) {
        throw new BadRequestException(error instanceof Error ? error.message : "退款到账日期不能早于付款日期");
      }
      const accountId = this.text(input.accountId, "实际收款的资金账户");
      const fingerprint = this.fingerprint({ kind: "actual_purchase_batch_refund", batchId, executionType: input.executionType, executionId: input.executionId, actorUserId, amountCents: amountCents.toString(), receivedAt: chinaDateOnly(receivedAt), reason, accountId });
      const existing = await tx.paymentExecutionRefund.findUnique({ where: { idempotencyKey } });
      if (existing) {
        if (existing.payloadFingerprint !== fingerprint) throw new ConflictException("退款登记幂等键已用于不同请求，请查询原结果");
        const password = this.text(input.confirmationPassword, "当前登录密码");
        await this.auth.confirmPassword(actorUserId, password, tx);
        return { id: existing.id, amountCents: existing.amountCents.toString(), replayed: true };
      }
      const refunded = await tx.paymentExecutionRefund.aggregate({
        where: input.executionType === "spot_procurement_payment_execution"
          ? { executionType: input.executionType, spotProcurementPaymentExecutionId: execution.id }
          : { executionType: input.executionType, expenseClaimPaymentExecutionId: execution.id },
        _sum: { amountCents: true }
      });
      const already = refunded._sum.amountCents ?? 0n;
      if (already + amountCents > execution.amountCents) throw new BadRequestException(`累计退款不得超过原实付金额 ¥${formatMoneyCentsAsYuan(execution.amountCents)}，请核对后重新填写`);
      const password = this.text(input.confirmationPassword, "当前登录密码");
      await this.auth.confirmPassword(actorUserId, password, tx);
      const refundId = randomUUID();
      const funding = await appendPaymentFinancialFunding(tx, {
        kind: "payment_refund",
        direction: "credit",
        accountId,
        projectId: batch.projectId,
        executionId: execution.id,
        referenceId: refundId,
        reason,
        occurredOn: chinaDateOnly(receivedAt),
        amountCents,
        actorUserId,
        actorRoles
      });
      const refund = await tx.paymentExecutionRefund.create({
        data: {
          id: refundId,
          idempotencyKey,
          executionType: input.executionType,
          ...(input.executionType === "spot_procurement_payment_execution"
            ? { spotProcurementPaymentExecutionId: execution.id }
            : { expenseClaimPaymentExecutionId: execution.id }),
          projectId: batch.projectId,
          accountId,
          fundRegistrationId: funding.registrationId,
          amountCents,
          receivedAt,
          reason,
          evidenceReference: this.optional(input.evidenceReference),
          recordedByUserId: actorUserId,
          payloadFingerprint: fingerprint
        }
      });
      if (spotPayment && typeof spotPayment.paidAmountCents === "bigint" && typeof tx.spotProcurementPayment?.update === "function") {
        const spotRefundAgg = await tx.paymentExecutionRefund.aggregate({
          where: {
            executionType: "spot_procurement_payment_execution",
            spotExecution: { paymentId: spotPayment.id, voidedAt: null }
          },
          _sum: { amountCents: true }
        });
        const refundedOnPayment = spotRefundAgg._sum.amountCents ?? 0n;
        const netPaidOnPayment = spotPayment.paidAmountCents > refundedOnPayment
          ? spotPayment.paidAmountCents - refundedOnPayment
          : 0n;
        const nextSpotStatus = deriveSpotProcurementPaymentExecutionStatus({
          companyPaymentAmountCents: spotPayment.companyPaymentAmountCents,
          canceledCompanyPaymentAmountCents: spotPayment.canceledCompanyPaymentAmountCents,
          paidAmountCents: netPaidOnPayment,
          supplierBalanceAmountCents: spotPayment.supplierBalanceAmountCents,
          canceledSupplierBalanceAmountCents: spotPayment.canceledSupplierBalanceAmountCents,
          executedSupplierBalanceAmountCents: spotPayment.executedSupplierBalanceAmountCents
        });
        await tx.spotProcurementPayment.update({
          where: { id: spotPayment.id },
          data: { status: nextSpotStatus }
        });
      }
      if (expenseClaim && typeof expenseClaim.fundedAmountCents === "bigint" && typeof tx.expenseClaim?.update === "function") {
        const claimRefundAgg = await tx.paymentExecutionRefund.aggregate({
          where: {
            executionType: "expense_claim_payment_execution",
            expenseClaimExecution: { is: { expenseClaimId: expenseClaim.id } }
          },
          _sum: { amountCents: true }
        });
        const refundedOnClaim = claimRefundAgg._sum.amountCents ?? 0n;
        const payableCents = expenseClaim.companyPayableAmountCents ?? expenseClaim.requestedAmountCents;
        const claimCapacity = projectClaimPaymentCapacity({
          payableCents,
          fundedCents: expenseClaim.fundedAmountCents,
          refundedCents: refundedOnClaim
        });
        await tx.expenseClaim.update({
          where: { id: expenseClaim.id },
          data: { status: claimCapacity.status }
        });
      }
      await this.audit.record(tx, { actorUserId, action: "actual_purchase_batch.refund.record", businessType: "actual_purchase_batch", businessId: batchId, metadata: { refundId: refund.id, executionType: input.executionType, executionId: execution.id, amountCents: amountCents.toString(), accountId } });
      return { id: refund.id, amountCents: moneyCentsToApi(amountCents), replayed: false };
    });
  }

  private correctionView(
    row: { id: string; status: string; originalTotalAmountCents: bigint; correctedTotalAmountCents: bigint; correctionDeltaCents: bigint; reason: string; requestedByUserId: string; confirmedByUserId: string | null; confirmedAt: Date | null; createdAt: Date },
    capabilities?: {
      approvalInstanceId?: string | null;
      canWithdrawApproval?: boolean;
      canEditDraft?: boolean;
      canResubmit?: boolean;
      canAbandonDraft?: boolean;
    }
  ) {
    return {
      id: row.id,
      status: row.status,
      originalTotalAmountCents: moneyCentsToApi(row.originalTotalAmountCents),
      correctedTotalAmountCents: moneyCentsToApi(row.correctedTotalAmountCents),
      correctionDeltaCents: moneyCentsToApi(row.correctionDeltaCents),
      reason: row.reason,
      requestedByUserId: row.requestedByUserId,
      confirmedByUserId: row.confirmedByUserId,
      confirmedAt: row.confirmedAt,
      createdAt: row.createdAt,
      ...(capabilities ?? {})
    };
  }
}
