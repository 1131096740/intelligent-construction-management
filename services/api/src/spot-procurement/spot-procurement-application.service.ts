import { currentSpotMaterialRoleKeys } from "./spot-procurement-material-role-scope";
import { delegatedSpotApprovalIdentity } from "../approval/spot-approval-duty-access";
import { AuthService } from "../auth/auth.service";
import { isActiveSuperAdmin } from "../auth/super-admin-check";
import { loadEffectiveProjectApprovalAssignments } from "../approval/project-approval-assignments";
import { SpotProcurementApprovalNotificationService } from "./spot-procurement-approval-notification.service";
import { lockMasterDataRow } from "../master-data/master-data-lifecycle";
import { activeApprovalNodeIndexes, isParallelApprovalRound, isSerialApprovalRound } from "../approval/parallel-approval-protocol";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional
} from "@nestjs/common";
import {
  Prisma,
  type SpotProcurementAttachment,
  type SpotProcurementLine
} from "@prisma/client";
import {
  normalizeBusinessAmount, normalizeBusinessQuantity, calculateBusinessLineAmount,
  resolveEffectiveRoleKeys,
  type RoleKey
} from "@jiangkong/shared-domain";
import { pendingRoleKeysForFrozenApprovalNode } from "../approval/approval-node-access";
import { ApprovalFormService } from "../approval/approval-form.service";
import { isSuperAdminUser } from "../approval/approval-review-identity";
import { assertOrdinaryApplicantCannotReview, confirmApprovalSelfReview } from "../approval/approval-self-review";
import { snapshotApprovalSignature , withApprovalIdentity } from "../approval/approval-signature-snapshot";
import { assertCanWithdrawApprovalInstanceBeforeFirstApproval } from "../approval/approval-withdrawal-guard";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import {
  collapseUnicodeWhitespace,
  trimUnicodeWhitespace
} from "../validation/unicode-whitespace";
import type {
  SpotProcurementAttachmentDto,
  SpotProcurementDraftDto
} from "./dto/create-spot-procurement.dto";
import type { CreateSpotProcurementDto } from "./dto/create-spot-procurement.dto";
import type { CreateSpotProcurementVersionDto } from "./dto/create-spot-procurement-version.dto";
import type { ConfirmAbnormalTerminationDto } from "./dto/confirm-abnormal-termination.dto";
import type { RejectAbnormalTerminationDto } from "./dto/reject-abnormal-termination.dto";
import type { WithdrawAbnormalTerminationDto } from "./dto/withdraw-abnormal-termination.dto";
import type { AbandonSpotProcurementDraftDto } from "./dto/abandon-spot-procurement-draft.dto";
import type { ReviewSpotProcurementDto } from "./dto/review-spot-procurement.dto";
import type { RequestAbnormalTerminationDto } from "./dto/request-abnormal-termination.dto";
import type { UpdateSpotProcurementDraftDto } from "./dto/update-spot-procurement-draft.dto";
import type { WithdrawSpotProcurementApprovalDto } from "./dto/withdraw-spot-procurement-approval.dto";
import {
  procurementApprovalNodes,
  type SpotProcurementApprovalNode
} from "./spot-procurement-approval-nodes";
import { SpotProcurementPilotService } from "./spot-procurement-pilot.service";
import { SpotProcurementPaymentArchiveService } from "./spot-procurement-payment-archive.service";
import { FileService } from "../file/file.service";

export interface SpotProcurementCloseAttachmentReadModel {
  id: string;
  fileId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: string;
  uploadedByUserId: string;
  uploadedByName: string;
  createdAt: string;
}

export async function loadSpotProcurementCloseAttachments(
  client: PrismaService | Prisma.TransactionClient,
  procurementId: string
): Promise<SpotProcurementCloseAttachmentReadModel[]> {
  const typed = client as unknown as {
    spotProcurementCloseAttachment?: {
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
  if (typeof typed.spotProcurementCloseAttachment?.findMany !== "function") {
    return [];
  }
  const rows = await typed.spotProcurementCloseAttachment.findMany({
    where: { procurementId },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }]
  });
  if (!rows.length) return [];
  const fileIds = [...new Set(rows.map((item) => item.fileId))];
  const uploaderIds = [...new Set(rows.map((item) => item.uploadedByUserId))];
  const [files, users] = await Promise.all([
    typeof client.fileObject?.findMany === "function"
      ? client.fileObject.findMany({
          where: { id: { in: fileIds } },
          select: { id: true, originalName: true, mimeType: true, sizeBytes: true }
        })
      : Promise.resolve([]),
    typeof client.user?.findMany === "function"
      ? client.user.findMany({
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
import { SPOT_PROCUREMENT_BUSINESS_TYPES } from "./spot-procurement.constants";
import { BusinessEntryTransactionService } from "../business-entry-definition/business-entry-transaction.service";
import { BusinessEntryDefinitionService } from "../business-entry-definition/business-entry-definition.service";
import { BUSINESS_ENTRY_DEFINITION_REGISTRY } from "../business-entry-definition/business-entry-definition.scene-registry";

const CREATE_ROLES = new Set<RoleKey>(["material_staff", "material_director"]);
const VOID_ROLES = new Set<RoleKey>(["project_manager", "finance_director"]);
const ABNORMAL_TERMINATION_REQUEST_ROLES = new Set<RoleKey>([
  "material_director"
]);
const ABNORMAL_TERMINATION_CONFIRM_ROLES = new Set<RoleKey>([
  "finance_director"
]);

type ProcurementLockRow = {
  id: string;
  projectId: string;
  code: string;
  applicantUserId: string;
  handlerUserId: string;
  currentVersionId: string | null;
  status: string;
  closedAt: Date | null;
  closedByUserId?: string | null;
  closeNote?: string | null;
  supplierPartyId: string | null;
  supplierKey: string | null;
  supplierNameSnapshot: string | null;
  approvedAmountCents: bigint | null;
  actualCostCents: bigint | null;
  abandonedAt: Date | null;
  abandonedByUserId: string | null;
  abandonReason: string | null;
};

type AbandonmentVersionRow = { id: string; submittedAt: Date | null };
type AbandonmentPaymentRow = {
  id: string;
  status: string;
  submittedAt: Date | null;
  supplierBalanceAmountCents: bigint;
};
type AbandonmentApprovalRow = {
  id: string;
  businessType: string;
  status: string;
};
type AbandonmentReservationRow = {
  accountId: string;
  paymentId: string;
  amountCents: bigint;
  releasedAmountCents: bigint;
  status: string;
};
type AbandonmentReceiptRow = {
  id: string;
  status: string;
  currentRevisionNo: number;
  firstSubmittedAt: Date | null;
  submittedAt: Date | null;
  invalidatedAt: Date | null;
};

type TerminationFacts = {
  versions: AbandonmentVersionRow[];
  payments: AbandonmentPaymentRow[];
  approvals: AbandonmentApprovalRow[];
  approvalActionCount: number;
  reservations: AbandonmentReservationRow[];
  executionCount: number;
  receipt: AbandonmentReceiptRow | null;
  activeDelegationIds: string[];
  receiptReviewCount: number;
  discrepancyCount: number;
  refundCount: number;
  archiveCount: number;
};

type VersionLockRow = {
  requestProtocolVersion?: number;
  draftRevision?: number;
  id: string;
  procurementId: string;
  versionNo: number;
  status: string;
  reason: string;
  note: string | null;
  supplierPartyId: string | null;
  supplierKey: string | null;
  supplierNameSnapshot: string | null;
  handlerUserId: string;
  applicationDepartmentSnapshot: string;
  applicationNameSnapshot: string;
  purchaserNameSnapshot: string;
  purchaserDepartmentId: string | null;
  purchaserDepartmentNameSnapshot: string;
  requestedArrivalAt: Date | null;
  estimatedTotalAmount: Prisma.Decimal | null;
  totalAmountCents: bigint | null;
  changeReason: string | null;
  changeSummary: Prisma.JsonValue | null;
  submittedAt: Date | null;
  approvedAt: Date | null;
  createdByUserId: string;
};

type FrozenVersionFacts = {
  lines: SpotProcurementLine[];
  attachments: SpotProcurementAttachment[];
};

type ApprovalLockRow = {
  id: string;
  status: string;
  currentNodeIndex: number;
  frozenNodes: Prisma.JsonValue;
  applicantUserId: string;
};

type AbnormalTerminationLockRow = {
  id: string;
  procurementId: string;
  status: string;
  reason: string;
  requestedByUserId: string;
  requestedAt: Date;
  confirmedByUserId: string | null;
  confirmedAt: Date | null;
  rejectedByUserId?: string | null;
  rejectedAt?: Date | null;
  rejectionReason?: string | null;
};

type PurchaserSnapshot = {
  userId: string;
  name: string;
  departmentId: string | null;
  departmentName: string;
};

type PreparedDraft = {
  applicationDepartment: string;
  applicationName: string;
  requestedArrivalAt: Date | null;
  estimatedTotalAmount: Prisma.Decimal | null;
  purchaser: PurchaserSnapshot;
  reason: string;
  note: string | null;
  lines: Array<{
    sortOrder: number;
    materialName: string;
    specification: string | null;
    unit: string | null;
    quantity: Prisma.Decimal | null;
    estimatedUnitPrice: Prisma.Decimal | null;
    estimatedAmount: Prisma.Decimal | null;
    note: string | null;
  }>;
  attachments: Array<{
    fileId: string;
    category: string;
    uploadedByUserId: string;
  }>;
};

@Injectable()
export class SpotProcurementApplicationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly pilot: SpotProcurementPilotService,
    private readonly approvalForms: ApprovalFormService,
    private readonly archives?: SpotProcurementPaymentArchiveService,
    private readonly entryTransactions?: BusinessEntryTransactionService,
    private readonly entryDefinitions?: BusinessEntryDefinitionService,
    @Optional() private readonly notifications?: SpotProcurementApprovalNotificationService,
    @Optional() private readonly auth?: AuthService,
    @Optional() private readonly files?: FileService
  ) {}

  getCreateEntryDefinitions(actorUserId: string, projectId: string) {
    return this.prisma.$transaction(async (tx) => {
      this.pilot.assertEnabled(projectId);
      await this.requireActiveProject(tx, projectId);
      const actorRoles = await this.loadActorRoleKeys(tx, actorUserId, projectId);
      this.requireAnyRole(actorRoles, CREATE_ROLES, "只有物资员或物资主管可以创建零星采购");
      await this.requireCurrentPurchaser(tx, actorUserId, projectId, actorRoles);
      return {
        application: BUSINESS_ENTRY_DEFINITION_REGISTRY.getSceneDefinitionForRoles(
          "spot_procurement.request_v2",
          actorRoles,
          "edit"
        ),
        line: BUSINESS_ENTRY_DEFINITION_REGISTRY.getSceneDefinitionForRoles(
          "spot_procurement.request_line_v2",
          actorRoles,
          "edit"
        )
      };
    });
  }

  createDraft(actorUserId: string, input: CreateSpotProcurementDto) {
    return this.runWrite(() =>
      this.prisma.$transaction(async (tx) => {
        this.pilot.assertEnabled(input.projectId);
        await this.requireActiveProject(tx, input.projectId, true);
        const actorRoles = await this.loadActorRoleKeys(
          tx,
          actorUserId,
          input.projectId
        );
        this.requireAnyRole(actorRoles, CREATE_ROLES, "只有物资员或物资主管可以创建零星采购");
        const purchaser = await this.requireCurrentPurchaser(
          tx,
          actorUserId,
          input.projectId,
          actorRoles
        );
        const prepared = await this.prepareDraft(
          tx,
          input,
          purchaser,
          new Set([actorUserId]),
          new Set()
        );
        const procurement = await tx.spotProcurement.create({
          data: {
            projectId: input.projectId,
            code: await this.nextApplicationCode(tx),
            supplierPartyId: null,
            supplierKey: null,
            supplierNameSnapshot: null,
            applicantUserId: actorUserId,
            handlerUserId: purchaser.userId,
            status: "draft",
            approvedAmountCents: null
          }
        });
        const version = await tx.spotProcurementVersion.create({
          data: this.versionCreateData(procurement.id, 1, "draft", prepared, actorUserId)
        });
        await this.replaceVersionFacts(tx, version.id, prepared);
        await tx.spotProcurement.update({
          where: { id: procurement.id },
          data: { currentVersionId: version.id }
        });
        await this.validateApplicationEntryDraft(
          tx,
          actorUserId,
          procurement,
          version as unknown as VersionLockRow,
          await this.loadFrozenVersionFacts(tx, version.id),
          input.entryDefinitionVersions
        );
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.draft.create",
          businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.application,
          businessId: version.id,
          metadata: {
            projectId: input.projectId,
            procurementId: procurement.id,
            versionNo: 1,
            applicationDepartment: prepared.applicationDepartment,
            applicationName: prepared.applicationName
          }
        });
        return this.applicationReadModel(procurement, version);
      })
    );
  }

  updateDraft(
    procurementId: string,
    actorUserId: string,
    input: UpdateSpotProcurementDraftDto
  ) {
    return this.runWrite(() =>
      this.prisma.$transaction(async (tx) => {
        const procurement = await this.requireLockedProcurement(tx, procurementId);
        this.pilot.assertEnabled(procurement.projectId);
        const version = await this.requireLockedCurrentVersion(tx, procurement);
        this.assertEditableDraft(procurement, version);
        const actorRoles = await this.requireDraftOwnerRole(tx, procurement, actorUserId);
        const requestedProjectId = input.projectId?.trim();
        const isSwitchingProject = Boolean(
          requestedProjectId && requestedProjectId !== procurement.projectId
        );
        if (isSwitchingProject) {
          const approvedVersion =
            typeof tx.spotProcurementVersion?.findFirst === "function"
              ? await tx.spotProcurementVersion.findFirst({
                  where: { procurementId: procurement.id, status: "approved" },
                  select: { id: true }
                })
              : null;
          if (approvedVersion) {
            throw new ConflictException("已审批生效后的采购变更草稿不可修改所属项目");
          }
          this.pilot.assertEnabled(requestedProjectId!);
          await this.requireActiveProject(tx, requestedProjectId!, true);
          const targetRoles = await this.loadActorRoleKeys(
            tx,
            actorUserId,
            requestedProjectId!
          );
          this.requireAnyRole(
            await currentSpotMaterialRoleKeys(tx, actorUserId, targetRoles),
            CREATE_ROLES,
            "当前账号在目标项目不具备零星材料采购创建权限"
          );
          await this.requireCurrentPurchaser(
            tx,
            actorUserId,
            requestedProjectId!,
            targetRoles
          );
        }
        const currentFacts =
          await this.requireCanonicalRealApplicationFacts(
            tx,
            procurement,
            version,
            { requireNoDownstreamFacts: true }
          );
        const purchaser = await this.requireFrozenPurchaser(
          tx,
          version,
          actorUserId,
          procurement.projectId,
          actorRoles
        );
        const current = await this.storedDraft(
          tx,
          version,
          currentFacts
        );
        const merged: SpotProcurementDraftDto = {
          ...current,
          ...input,
          note: input.note === undefined ? current.note : input.note,
          attachments: input.attachments === undefined ? current.attachments : input.attachments
        };
        const prepared = await this.prepareDraft(
          tx,
          merged,
          purchaser,
          new Set([procurement.applicantUserId, actorUserId]),
          new Set(current.attachments?.map((attachment) => attachment.fileId) ?? [])
        );
        this.requireDraftRevision(version, input);
        this.requirePreparedProtocol(version, prepared);
        let effectiveProcurement = procurement;
        if (isSwitchingProject) {
          await tx.spotProcurement.update({
            where: { id: procurement.id },
            data: { projectId: requestedProjectId! }
          });
          effectiveProcurement = {
            ...procurement,
            projectId: requestedProjectId!
          };
        }
        await tx.spotProcurementVersion.update({
          where: { id: version.id },
          data: { ...this.versionUpdateData(prepared), ...(version.requestProtocolVersion === 2 ? {draftRevision: version.draftRevision! + 1} : {}) }
        });
        await this.replaceVersionFacts(tx, version.id, prepared);
        await this.validateApplicationEntryDraft(
          tx,
          actorUserId,
          effectiveProcurement,
          { ...version, ...this.versionUpdateData(prepared) },
          await this.loadFrozenVersionFacts(tx, version.id),
          input.entryDefinitionVersions
        );
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.draft.update",
          businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.application,
          businessId: version.id,
          metadata: {
            procurementId,
            versionNo: version.versionNo,
            ...(isSwitchingProject
              ? {
                  previousProjectId: procurement.projectId,
                  projectId: requestedProjectId!
                }
              : {})
          }
        });
        return this.applicationReadModel(effectiveProcurement, {
          ...version,
          ...this.versionUpdateData(prepared),
          ...(version.requestProtocolVersion === 2 ? {draftRevision: version.draftRevision! + 1} : {})
        });
      })
    );
  }

  submit(procurementId: string, actorUserId: string, input: {expectedDraftRevision?: number; expectedVersionId?: string} = {}) {
    return this.runWrite(async () => {
      let approvalBusinessId: string | null = null;
      const result = await this.prisma.$transaction(async (tx) => {
        const procurement = await this.requireLockedProcurement(tx, procurementId);
        this.pilot.assertEnabled(procurement.projectId);
        const version = await this.requireLockedCurrentVersion(tx, procurement);
        approvalBusinessId = version.id;
        this.assertEditableDraft(procurement, version);
        this.requireDraftRevision(version, input);
        const actorRoles = await this.requireDraftOwnerRole(tx, procurement, actorUserId);
        const canonicalFacts = await this.requireCanonicalRealApplicationFacts(
          tx,
          procurement,
          version,
          { requireNoDownstreamFacts: true }
        );
        if (!this.entryTransactions) {
          throw new ConflictException("采购统一填写冻结能力未配置，请联系管理员处理");
        }
        await this.freezeApplicationEntrySnapshots(
          tx,
          actorUserId,
          procurement,
          version,
          canonicalFacts
        );
        const now = new Date();
        const frozenNodes = procurementApprovalNodes(actorRoles);

        const approval = await tx.approvalInstance.create({
          data: {
            flowType: "spot_procurement.approve",
            businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.application,
            businessId: version.id,
            status: "approval_pending",
            currentNodeIndex: 0,
            frozenNodes: frozenNodes as unknown as Prisma.InputJsonValue,
            applicantUserId: procurement.applicantUserId
          }
        });
        await this.notifications?.queueInTransaction(tx, approval, procurement.projectId, procurement.code);
        await tx.spotProcurementVersion.update({
          where: { id: version.id },
          data: { status: "approval_pending", submittedAt: now }
        });
        await tx.spotProcurement.update({
          where: { id: procurement.id },
          data: { status: "approval_pending" }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.approval.submit",
          businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.application,
          businessId: version.id,
          metadata: {
            procurementId,
            approvalInstanceId: approval.id,
            frozenNodes: frozenNodes as unknown as Prisma.InputJsonValue
          }
        });
        return this.applicationReadModel(
          { ...procurement, status: "approval_pending" },
          { ...version, status: "approval_pending" }
        );
      });
      await this.notifications?.dispatchQueued().catch(() => undefined);
      if (approvalBusinessId) {
        await this.approvalForms.tryRefreshLatestForBusiness(
          SPOT_PROCUREMENT_BUSINESS_TYPES.application,
          approvalBusinessId,
          actorUserId,
          "approval.submit"
        );
      }
      return result;
    });
  }

  withdrawApproval(
    procurementId: string,
    actorUserId: string,
    input: WithdrawSpotProcurementApprovalDto
  ) {
    return this.runWrite(async () => {
      let approvalBusinessId: string | null = null;
      const result = await this.prisma.$transaction(async (tx) => {
        const procurement = await this.requireLockedProcurement(tx, procurementId);
        if (actorUserId !== procurement.applicantUserId) {
          throw new ForbiddenException("只有采购申请人可以撤回审批");
        }
        this.pilot.assertEnabled(procurement.projectId);
        const version = await this.requireLockedCurrentVersion(tx, procurement);
        approvalBusinessId = version.id;
        if (procurement.status !== "approval_pending" || version.status !== "approval_pending") {
          throw new ConflictException("当前采购申请不在审批中，不能撤回");
        }
        const approval = await this.requireLockedApprovalInstance(tx, version.id, "approval_pending");
        if (
          approval.applicantUserId !== procurement.applicantUserId
        ) {
          throw new ConflictException(
            "采购审批申请人与采购申请人不一致，请联系管理员处理"
          );
        }
        if (
          input.expectedVersionId !== version.id ||
          input.expectedApprovalInstanceId !== approval.id ||
          input.expectedNodeIndex !== approval.currentNodeIndex
        ) {
          throw new ConflictException(
            "采购审批坐标已变化，请刷新页面后重试"
          );
        }
        await assertCanWithdrawApprovalInstanceBeforeFirstApproval(tx, approval);
        const revisionFacts =
          await this.requireCanonicalRealApplicationFacts(
            tx,
            procurement,
            version,
            { requireNoDownstreamFacts: true }
          );
        const withdrawReason = input.reason?.trim() || "申请人撤回采购审批";
        await tx.approvalInstance.update({ where: { id: approval.id }, data: { status: "withdrawn" } });
        await tx.approvalActionLog.create({
          data: { approvalInstanceId: approval.id, action: "withdraw", actorUserId, comment: withdrawReason }
        });
        const draft = await this.createRevisionFromVersion(
          tx,
          procurement,
          version,
          actorUserId,
          "withdrawn",
          withdrawReason,
          revisionFacts
        );
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.approval.withdraw",
          businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.application,
          businessId: version.id,
          metadata: {
            procurementId,
            sourceVersionId: version.id,
            newVersionId: draft.id,
            expectedVersionId: input.expectedVersionId,
            expectedApprovalInstanceId:
              input.expectedApprovalInstanceId,
            expectedNodeIndex: input.expectedNodeIndex
          }
        });
        return this.applicationReadModel({ ...procurement, status: "draft" }, draft);
      });
      if (approvalBusinessId) {
        await this.approvalForms.tryRefreshLatestForBusiness(
          SPOT_PROCUREMENT_BUSINESS_TYPES.application,
          approvalBusinessId,
          actorUserId,
          "approval.withdraw"
        );
      }
      return result;
    });
  }

  review(
    procurementId: string,
    actorUserId: string,
    input: ReviewSpotProcurementDto
  ) {
    return this.runWrite(async () => {
      let approvalBusinessId: string | null = null;
      const result = await this.prisma.$transaction(async (tx) => {
        const procurement = await this.requireLockedProcurement(tx, procurementId);
        this.pilot.assertEnabled(procurement.projectId);
        const version = await this.requireLockedCurrentVersion(tx, procurement);
        approvalBusinessId = version.id;
        if (procurement.status !== "approval_pending" || version.status !== "approval_pending") {
          throw new ConflictException("当前采购版本不在审批中");
        }
        const approval = await this.requireLockedApprovalInstance(tx, version.id, "approval_pending");
        const parallel = isParallelApprovalRound(approval.frozenNodes);
        const serialV1 = isSerialApprovalRound(approval.frozenNodes);
        const reviewNodeIndex = parallel ? input.expectedNodeIndex : approval.currentNodeIndex;
        if (!activeApprovalNodeIndexes(approval.frozenNodes, approval.currentNodeIndex).includes(reviewNodeIndex)) {
          throw new ConflictException("该审批职责已处理或坐标已变化，请刷新页面后重试");
        }
        const pendingRoles = pendingRoleKeysForFrozenApprovalNode(
          approval.frozenNodes,
          reviewNodeIndex
        );
        const actorRoles = parallel || serialV1
          ? (await loadEffectiveProjectApprovalAssignments(tx, procurement.projectId, pendingRoles, actorUserId)).filter(row => row.userIsActive && row.userId === actorUserId && row.projectId === procurement.projectId).map(row => row.roleKey as RoleKey)
          : await this.loadActorRoleKeys(tx, actorUserId, procurement.projectId);
        if (actorRoles.includes("super_admin") || await isSuperAdminUser(tx, actorUserId)) {
          throw new ForbiddenException("技术管理员不能处理业务审批");
        }
        const delegation = (parallel || serialV1) && !pendingRoles.some(role => actorRoles.includes(role))
          ? await delegatedSpotApprovalIdentity(tx, {instanceId: approval.id, nodeIndex: reviewNodeIndex, actorUserId, projectId: procurement.projectId, pendingRoleKeys: pendingRoles}) : null;
        const approvedRoleKey = pendingRoles.find((roleKey) => actorRoles.includes(roleKey)) ?? delegation?.approvedRoleKey;
        if (!approvedRoleKey) {
          throw new ForbiddenException("当前用户不是本审批节点处理人");
        }
        const representedUserId = delegation?.representedUserId ?? actorUserId;
        const viaAssignment = Boolean(delegation);
        assertOrdinaryApplicantCannotReview({
          applicantUserId: approval.applicantUserId,
          actorUserId,
          actorRoleKeys: actorRoles,
          approvedRoleKey,
          representedUserId,
          viaAssignment
        });
        if (
          approval.applicantUserId !== procurement.applicantUserId
        ) {
          throw new ConflictException(
            "采购审批申请人与采购申请人不一致，请联系管理员处理"
          );
        }
        if (
          input.expectedVersionId !== version.id ||
          input.expectedApprovalInstanceId !== approval.id ||
          input.expectedNodeIndex !== reviewNodeIndex
        ) {
          throw new ConflictException("采购审批坐标已变化，请刷新页面后重试");
        }
        const comment = optionalText(input.comment);
        if (input.decision !== "approve" && !comment) {
          throw new BadRequestException("驳回或退回采购申请时必须填写审批意见");
        }
        const selfReview = await confirmApprovalSelfReview({
          applicantUserId: approval.applicantUserId,
          actorUserId,
          actorRoleKeys: actorRoles,
          approvedRoleKey,
          representedUserId,
          viaAssignment,
          selfReviewReason: input.selfReviewReason,
          confirmationPassword: input.confirmationPassword,
          ...(this.auth ? {confirmPassword: (password: string) => this.auth!.confirmPassword(actorUserId, password, tx)} : {})
        });
        const revisionFacts =
          await this.requireCanonicalRealApplicationFacts(
            tx,
            procurement,
            version,
            { requireNoDownstreamFacts: true }
          );
        const isReturnToPrevious =
          input.decision === "return_to_previous" || input.decision === "reject_previous";
        if (isReturnToPrevious) {
          if (parallel) {
            throw new BadRequestException("并联审批只能退回原申请人修改");
          }
          if (reviewNodeIndex === 0) {
            throw new BadRequestException("当前已经是第一个审批节点，不能退回上一节点");
          }
          const previousNodeIndex = reviewNodeIndex - 1;
          const resetNodes = (approval.frozenNodes as Array<Record<string, unknown>>).map((n, idx) =>
            idx === previousNodeIndex || idx === reviewNodeIndex ? { ...n, approvedRoleKeys: [] } : n
          );
          await tx.approvalActionLog.create({
            data: {
              approvalInstanceId: approval.id,
              action: "return_to_previous",
              actorUserId,
              comment,
              approvedRoleKey,
              representedUserId: delegation?.representedUserId ?? actorUserId,
              metadata: {
                reviewRoleKey: approvedRoleKey,
                nodeIndex: reviewNodeIndex,
                returnToNodeIndex: previousNodeIndex,
                ...(delegation ? { delegationId: delegation.delegationId } : {}),
                ...selfReview.metadata
              }
            }
          });
          await tx.approvalInstance.update({
            where: { id: approval.id },
            data: {
              currentNodeIndex: previousNodeIndex,
              frozenNodes: resetNodes as unknown as Prisma.InputJsonValue,
              status: "approval_pending"
            }
          });
          await this.recordReviewAudit(tx, actorUserId, version.id, procurement.id, "return_to_previous", approvedRoleKey, {
            fromNodeIndex: reviewNodeIndex,
            toNodeIndex: previousNodeIndex
          });
          if (version.requestProtocolVersion === 2) {
            await this.notifications?.queueInTransaction(
              tx,
              { ...approval, currentNodeIndex: previousNodeIndex, frozenNodes: resetNodes } as never,
              procurement.projectId,
              procurement.code
            );
          }
          return this.applicationReadModel(procurement, version);
        }
        const signature =
          input.decision === "approve"
            ? await snapshotApprovalSignature(tx, actorUserId, {
                required: true
              })
            : null;
        await tx.approvalActionLog.create({
          data: await withApprovalIdentity(tx, {
            approvalInstanceId: approval.id,
            action: input.decision,
            actorUserId,
            comment,
            approvedRoleKey,
            representedUserId: delegation?.representedUserId ?? actorUserId,
            ...(signature
              ? {
                  signatureFileIdSnapshot: signature.fileId,
                  signatureSha256Snapshot: signature.sha256,
                  signatureVersionIdSnapshot: signature.versionId
                }
              : {}),
            metadata: { reviewRoleKey: approvedRoleKey, ...(delegation ? {delegationId: delegation.delegationId} : {}), ...selfReview.metadata }
          }, signature)
        });
        if (input.decision === "reject" && !parallel && !serialV1) {
          await tx.approvalInstance.update({ where: { id: approval.id }, data: { status: "rejected" } });
          await tx.spotProcurementVersion.update({ where: { id: version.id }, data: { status: "rejected" } });
          await tx.spotProcurement.update({ where: { id: procurement.id }, data: { status: "draft" } });
          await this.recordReviewAudit(tx, actorUserId, version.id, procurement.id, input.decision, approvedRoleKey);
          return this.applicationReadModel({ ...procurement, status: "draft" }, { ...version, status: "rejected" });
        }
        if (input.decision === "return_to_applicant" || (input.decision === "reject" && (parallel || serialV1))) {
          await tx.approvalInstance.update({ where: { id: approval.id }, data: { status: input.decision === "reject" ? "rejected" : "returned_to_applicant" } });
          const draft = await this.createRevisionFromVersion(
            tx,
            procurement,
            version,
            actorUserId,
            "returned",
            comment as string,
            revisionFacts
          );
          await this.recordReviewAudit(tx, actorUserId, version.id, procurement.id, input.decision, approvedRoleKey, {
            sourceVersionId: version.id,
            newVersionId: draft.id
          });
          if (version.requestProtocolVersion === 2) {
            await this.notifications?.queueCorrectionInTransaction(tx, approval, draft.id, reviewNodeIndex);
          }
          return this.applicationReadModel({ ...procurement, status: "draft" }, draft);
        }
        const nextNodes = this.approveCurrentNode(approval.frozenNodes, reviewNodeIndex, approvedRoleKey);
        const remaining = activeApprovalNodeIndexes(nextNodes, approval.currentNodeIndex + 1);
        const isFinalNode = parallel ? remaining.length === 0 : approval.currentNodeIndex >= nextNodes.length - 1;
        if (!isFinalNode) {
          const nextNodeIndex = parallel ? remaining[0] : approval.currentNodeIndex + 1;
          await tx.approvalInstance.update({
            where: { id: approval.id },
            data: {
              currentNodeIndex: nextNodeIndex,
              frozenNodes: nextNodes as unknown as Prisma.InputJsonValue
            }
          });
          if (serialV1 && version.requestProtocolVersion === 2) {
            await this.notifications?.queueInTransaction(
              tx,
              { ...approval, currentNodeIndex: nextNodeIndex, frozenNodes: nextNodes } as never,
              procurement.projectId,
              procurement.code
            );
          }
          await this.recordReviewAudit(tx, actorUserId, version.id, procurement.id, input.decision, approvedRoleKey);
          return this.applicationReadModel(procurement, version);
        }
        const now = new Date();
        await tx.approvalInstance.update({
          where: { id: approval.id },
          data: { status: "approved", frozenNodes: nextNodes as unknown as Prisma.InputJsonValue }
        });
        await tx.spotProcurementVersion.updateMany({
          where: { procurementId: procurement.id, id: { not: version.id }, status: "approved" },
          data: { status: "invalidated" }
        });
        await tx.spotProcurementVersion.update({ where: { id: version.id }, data: { status: "approved", approvedAt: now } });
        await tx.spotProcurement.update({
          where: { id: procurement.id },
          data: { status: "approved_in_progress", currentVersionId: version.id, approvedAmountCents: null }
        });
        if (version.requestProtocolVersion === 2) {
          await this.notifications?.queuePurchaseInTransaction(tx, { ...approval, status: "approved" } as never, procurement.projectId, procurement.code, procurement.id);
          await this.recordReviewAudit(tx, actorUserId, version.id, procurement.id, input.decision, approvedRoleKey);
          return this.applicationReadModel({ ...procurement, status: "approved_in_progress" }, { ...version, status: "approved" });
        }
        const payment = await tx.spotProcurementPayment.create({
          data: {
            projectId: procurement.projectId,
            procurementId: procurement.id,
            procurementVersionId: version.id,
            code: `${procurement.code}-V${version.versionNo}-P001`,
            status: "draft",
            settlementAmountCents: 0n,
            supplierBalanceAmountCents: 0n,
            companyPaymentAmountCents: 0n,
            paidAmountCents: 0n,
            executedSupplierBalanceAmountCents: 0n,
            canceledAmountCents: 0n,
            canceledCompanyPaymentAmountCents: 0n,
            canceledSupplierBalanceAmountCents: 0n,
            payeeNameSnapshot: null,
            handlerUserId: version.handlerUserId,
            createdByUserId: actorUserId,
            paymentNote: null,
            draftOrigin: "auto_after_procurement_approval"
          }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.payment.draft.auto_create",
          businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
          businessId: payment.id,
          metadata: {
            procurementId: procurement.id,
            procurementVersionId: version.id,
            paymentCode: payment.code,
            reason: "采购审批完成后创建唯一无价付款草稿"
          }
        });
        await this.recordReviewAudit(tx, actorUserId, version.id, procurement.id, input.decision, approvedRoleKey);
        return this.applicationReadModel(
          { ...procurement, status: "approved_in_progress" },
          { ...version, status: "approved" }
        );
      });
      if (approvalBusinessId) {
        await this.approvalForms.tryRefreshLatestForBusiness(
          SPOT_PROCUREMENT_BUSINESS_TYPES.application,
          approvalBusinessId,
          actorUserId,
          `approval.${input.decision}`
        );
      }
      await this.notifications?.dispatchQueued().catch(() => undefined);
      return result;
    });
  }

  createVersion(
    procurementId: string,
    actorUserId: string,
    input: CreateSpotProcurementVersionDto
  ) {
    return this.runWrite(() =>
      this.prisma.$transaction(async (tx) => {
        const procurement = await this.requireLockedProcurement(tx, procurementId);
        this.pilot.assertEnabled(procurement.projectId);
        if (["closed", "voided", "abandoned", "abnormally_terminated"].includes(procurement.status)) {
          throw new ConflictException("当前采购状态不允许创建新版本");
        }
        const previous = await this.requireLockedCurrentVersion(tx, procurement);
        if (!["approved", "rejected"].includes(previous.status)) {
          throw new ConflictException("当前采购版本未完成审批或驳回，不能创建新版本");
        }
        const actorRoles = await this.requireDraftOwnerRole(tx, procurement, actorUserId);
        if (previous.requestProtocolVersion === 2 && previous.status === "approved") {
          throw new ConflictException("申请已全部批准，请另建申请补充需求，不能修订撤回采购待办");
        }
        const purchaser = await this.requireFrozenPurchaser(tx, previous, actorUserId, procurement.projectId, actorRoles);
        const changeReason = requiredText(input.changeReason, "请填写采购版本变更原因");
        const previousFacts =
          await this.requireCanonicalRealApplicationFacts(
            tx,
            procurement,
            previous
          );
        const previousDraft = await this.storedDraft(
          tx,
          previous,
          previousFacts
        );
        const prepared = await this.prepareDraft(
          tx,
          { ...previousDraft, ...input, attachments: input.attachments ?? previousDraft.attachments },
          purchaser,
          new Set([procurement.applicantUserId, actorUserId]),
          new Set(previousDraft.attachments?.map((attachment) => attachment.fileId) ?? [])
        );
        const payments = await tx.spotProcurementPayment.findMany({
          where: { procurementId: procurement.id },
          select: { id: true, status: true }
        });
        const execution = await tx.spotProcurementPaymentExecution.findFirst({
          where: { paymentId: { in: payments.map((payment) => payment.id) }, voidedAt: null },
          select: { id: true }
        });
        if (execution) {
          throw new ConflictException("采购已发生真实付款，不能通过普通版本变更覆盖既有事实");
        }
        const blockingPayment = payments.find(
          (payment) =>
            !["draft", "rejected", "withdrawn", "returned", "voided", "invalidated"].includes(
              payment.status
            )
        );
        if (blockingPayment) {
          throw new ConflictException(
            "当前采购存在审批中或已审批待付的付款单，请先撤回、驳回或作废后再创建新版本"
          );
        }
        await this.assertNoPendingLinkedReimbursement(tx, procurement.id, "创建新版本");
        this.requirePreparedProtocol(previous, prepared);
        const now = new Date();
        const draftPayments = payments
          .filter((payment) => payment.status === "draft" || payment.status === "returned")
          .map((payment) => payment.id);
        if (draftPayments.length) {
          await tx.spotProcurementPayment.updateMany({
            where: { id: { in: draftPayments }, status: { in: ["draft", "returned"] } },
            data: {
              status: "invalidated",
              invalidatedAt: now,
              invalidatedByUserId: actorUserId,
              invalidatedReason: `采购版本变更：${changeReason}`
            }
          });
        }
        await tx.spotProcurementVersion.update({ where: { id: previous.id }, data: { status: "invalidated" } });
        const version = await tx.spotProcurementVersion.create({
          data: {
            ...this.versionCreateData(procurement.id, previous.versionNo + 1, "draft", prepared, actorUserId),
            requestProtocolVersion: previous.requestProtocolVersion ?? 1,
            changeReason,
            changeSummary: { changes: ["采购申请材料范围或数量已变更，重新审批"] }
          }
        });
        await this.replaceVersionFacts(tx, version.id, prepared);
        await this.validateApplicationEntryDraft(
          tx,
          actorUserId,
          procurement,
          version as unknown as VersionLockRow,
          await this.loadFrozenVersionFacts(tx, version.id),
          input.entryDefinitionVersions
        );
        await tx.spotProcurement.update({
          where: { id: procurement.id },
          data: { currentVersionId: version.id, status: "draft", approvedAmountCents: null, actualCostCents: null }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.version.create",
          businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.application,
          businessId: version.id,
          metadata: { procurementId, previousVersionId: previous.id, versionNo: version.versionNo, changeReason }
        });
        return this.applicationReadModel({ ...procurement, status: "draft" }, version);
      })
    );
  }

  abandonDraft(
    procurementId: string,
    actorUserId: string,
    input: AbandonSpotProcurementDraftDto
  ) {
    return this.runWrite(() =>
      this.prisma.$transaction(async (tx) => {
        const procurement = await this.requireLockedProcurement(tx, procurementId);
        this.pilot.assertEnabled(procurement.projectId);
        const isSuperAdmin = await isActiveSuperAdmin(tx, actorUserId);
        if (procurement.status === "abandoned") {
          if (procurement.abandonedByUserId !== actorUserId && !isSuperAdmin) {
            throw new ForbiddenException("只有当前采购经办人可以查看放弃结果");
          }
          return {
            procurementId,
            status: "abandoned",
            action: procurement.abandonReason
              ? "abandon_application"
              : "delete_pristine_draft",
            abandonedAt: procurement.abandonedAt,
            idempotent: true
          };
        }
        if (procurement.status !== "draft") {
          throw new ConflictException("当前采购应使用撤销或异常终止，不能放弃草稿");
        }
        const currentVersion = await this.requireLockedCurrentVersion(tx, procurement);
        if (currentVersion.status !== "draft") {
          throw new ConflictException("当前采购版本不是可放弃草稿");
        }
        const isProxySuperAdmin = isSuperAdmin && procurement.handlerUserId !== actorUserId;
        if (!isProxySuperAdmin) {
          await this.requireDraftHandlerRole(tx, procurement, actorUserId);
        }
        const facts = await this.lockTerminationFacts(tx, procurement);
        this.assertNoFormalTerminationFacts(facts);
        await this.assertNoPendingLinkedReimbursement(tx, procurement.id, "撤销采购");

        const hasApprovalHistory =
          facts.versions.some((version) => version.submittedAt !== null) ||
          facts.approvals.length > 0 ||
          facts.approvalActionCount > 0;
        const expectedAction = hasApprovalHistory
          ? "abandon_application"
          : "delete_pristine_draft";
        if (isProxySuperAdmin && !hasApprovalHistory) {
          throw new ConflictException("未提交的采购草稿请由经办人删除，管理员仅可放弃已退回申请");
        }
        if (input.action !== expectedAction) {
          throw new ConflictException(
            hasApprovalHistory
              ? "该采购已有提交或审批历史，只能放弃申请"
              : "该采购从未提交，请使用删除草稿"
          );
        }
        const reason = hasApprovalHistory
          ? requiredText(input.reason, "放弃采购申请必须填写原因")
          : null;
        const now = new Date();
        this.releaseResidualReservations(facts);
        if (!hasApprovalHistory) {
          const [result] = await tx.$queryRaw<Array<{ deleted: boolean }>>(Prisma.sql`
            SELECT public.jg_delete_unsubmitted_spot_procurement(${procurementId}, ${actorUserId}) AS deleted
          `);
          if (!result?.deleted) throw new ConflictException("采购草稿已有提交或正式业务事实，不能删除，请刷新后核对");
          return { procurementId, status: "deleted", action: expectedAction, idempotent: false };
        }
        await this.invalidateSafeChildren(
          tx,
          procurementId,
          facts,
          actorUserId,
          `采购${hasApprovalHistory ? "申请放弃" : "草稿删除"}：${reason ?? "从未提交"}`,
          now
        );
        await tx.approvalInstance.updateMany({
          where: {
            id: { in: facts.approvals.map((approval) => approval.id) },
            status: {
              in: ["approval_pending", "in_progress", "returned_to_applicant"]
            }
          },
          data: { status: "cancelled" }
        });
        await tx.spotProcurementVersion.update({
          where: { id: currentVersion.id },
          data: {
            status: "abandoned",
            abandonedAt: now,
            abandonedByUserId: actorUserId,
            abandonReason: reason
          }
        });
        const updated = await tx.spotProcurement.updateMany({
          where: { id: procurementId, status: "draft", currentVersionId: currentVersion.id },
          data: {
            status: "abandoned",
            abandonedAt: now,
            abandonedByUserId: actorUserId,
            abandonReason: reason
          }
        });
        if (updated.count !== 1) {
          throw new ConflictException("采购草稿已变化，请刷新后重试");
        }
        await this.audit.record(tx, {
          actorUserId,
          action: hasApprovalHistory
            ? "spot_procurement.application.abandon"
            : "spot_procurement.draft.delete",
          businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.application,
          businessId: procurementId,
          metadata: {
            projectId: procurement.projectId,
            currentVersionId: currentVersion.id,
            reason,
            invalidatedPaymentIds: facts.payments
              .filter((payment) => payment.status === "draft")
              .map((payment) => payment.id),
            invalidatedReceiptId:
              facts.receipt && facts.receipt.invalidatedAt === null
                ? facts.receipt.id
                : null
          }
        });
        return {
          procurementId,
          status: "abandoned",
          action: expectedAction,
          abandonedAt: now,
          idempotent: false
        };
      })
    );
  }

  closeProcurement(
    procurementId: string,
    actorUserId: string,
    reasonInput?: string,
    closeAttachmentFileIdsInput?: string[]
  ) {
    const reason = reasonInput?.trim() || null;
    const closeAttachmentFileIds = [
      ...new Set(
        (closeAttachmentFileIdsInput ?? [])
          .map((item) => item?.trim())
          .filter((item): item is string => Boolean(item))
      )
    ];
    if (closeAttachmentFileIds.length > 10) {
      throw new BadRequestException("单次完成最多上传十份附件");
    }
    return this.runWrite(() =>
      this.prisma.$transaction(async (tx) => {
        const procurement = await this.requireLockedProcurement(tx, procurementId);
        this.pilot.assertEnabled(procurement.projectId);
        const isDirectOwner =
          actorUserId === procurement.applicantUserId ||
          actorUserId === procurement.handlerUserId;
        const roles = isDirectOwner
          ? []
          : await this.loadActorRoleKeys(tx, actorUserId, procurement.projectId);
        const isAllowed =
          isDirectOwner ||
          roles.includes("material_director") ||
          roles.includes("material_staff") ||
          roles.includes("project_manager");
        if (!isAllowed) {
          throw new ForbiddenException("只有采购发起人、项目物资员、物资部主管或项目经理可以标记采购完成");
        }
        if (procurement.status === "closed") {
          const closeAttachments = await loadSpotProcurementCloseAttachments(tx, procurement.id);
          return {
            procurementId: procurement.id,
            status: "closed",
            closedAt: procurement.closedAt,
            closeNote: procurement.closeNote ?? null,
            closeAttachments
          };
        }
        if (procurement.status !== "approved_in_progress") {
          throw new ConflictException("只有审批通过并办理中的零星材料采购可以标记完成");
        }
        const pendingApprovalPayments = await tx.spotProcurementPayment.count({
          where: { procurementId: procurement.id, status: "approval_pending" }
        });
        const pendingApprovalReimbursements =
          typeof tx.expenseClaim?.count === "function"
            ? await tx.expenseClaim.count({
                where: { spotProcurementId: procurement.id, status: "approval_pending" }
              })
            : 0;
        const pendingLinkedReimbursements =
          typeof (tx as { expenseClaimProcurementLink?: { count?: unknown } }).expenseClaimProcurementLink?.count === "function"
            ? await tx.expenseClaimProcurementLink.count({
                where: {
                  spotProcurementId: procurement.id,
                  isActive: true,
                  expenseClaim: { status: "approval_pending" }
                }
              })
            : 0;
        if (pendingApprovalPayments > 0 || pendingApprovalReimbursements > 0 || pendingLinkedReimbursements > 0) {
          throw new ConflictException("当前仍有审批中的零星材料付款或垫付报销，请等待审批结束后再标记完成");
        }
        const [pendingVersions, requestedTermination, unresolvedDiscrepancies] = await Promise.all([
          typeof tx.spotProcurementVersion?.count === "function"
            ? tx.spotProcurementVersion.count({
                where: {
                  procurementId: procurement.id,
                  status: { in: ["draft", "approval_pending"] }
                }
              })
            : Promise.resolve(0),
          typeof tx.spotProcurementAbnormalTermination?.findFirst === "function"
            ? tx.spotProcurementAbnormalTermination.findFirst({
                where: { procurementId: procurement.id, status: "requested" },
                select: { id: true }
              })
            : Promise.resolve(null),
          typeof tx.spotProcurementDiscrepancy?.count === "function"
            ? tx.spotProcurementDiscrepancy.count({
                where: {
                  procurementId: procurement.id,
                  invalidatedAt: null,
                  status: { not: "resolved" }
                }
              })
            : Promise.resolve(0)
        ]);
        if (pendingVersions > 0) {
          throw new ConflictException("当前采购存在草稿或审批中的修订版本，请先处理完毕后再标记完成");
        }
        if (requestedTermination) {
          throw new ConflictException("当前采购存在待确认的异常终止申请，请先撤回、驳回或确认后再标记完成");
        }
        if (unresolvedDiscrepancies > 0) {
          throw new ConflictException("当前采购存在未处理完毕的收货差异，请先处理完毕后再标记完成");
        }
        for (const fileId of closeAttachmentFileIds) {
          const file = this.files
            ? await this.files.assertFileHasNoBusinessBinding(tx, fileId)
            : await tx.fileObject.findUnique({ where: { id: fileId } });
          if (!file) {
            throw new NotFoundException("上传的完成附件不存在或已失效");
          }
          if (file.uploadedByUserId !== actorUserId) {
            throw new ForbiddenException("请使用本人上传的完成附件");
          }
        }
        const now = new Date();
        await tx.spotProcurement.update({
          where: { id: procurement.id },
          data: { status: "closed", closedAt: now, closedByUserId: actorUserId, closeNote: reason }
        });
        if (
          closeAttachmentFileIds.length > 0 &&
          typeof (tx as unknown as { spotProcurementCloseAttachment?: { createMany?: unknown } }).spotProcurementCloseAttachment?.createMany === "function"
        ) {
          await tx.spotProcurementCloseAttachment.createMany({
            data: closeAttachmentFileIds.map((fileId, index) => ({
              procurementId: procurement.id,
              fileId,
              uploadedByUserId: actorUserId,
              sortOrder: index + 1
            }))
          });
        }
        const closeAttachments = await loadSpotProcurementCloseAttachments(tx, procurement.id);
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.application.close",
          businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.application,
          businessId: procurement.id,
          metadata: {
            projectId: procurement.projectId,
            currentVersionId: procurement.currentVersionId,
            reason,
            closeAttachmentFileIds
          }
        });
        return {
          procurementId: procurement.id,
          status: "closed",
          closedAt: now,
          closeNote: reason,
          closeAttachments
        };
      })
    );
  }

  voidProcurement(procurementId: string, actorUserId: string, reasonInput: string) {
    return this.runWrite(() =>
      this.prisma.$transaction(async (tx) => {
        const procurement = await this.requireLockedProcurement(tx, procurementId);
        this.pilot.assertEnabled(procurement.projectId);
        if (["closed", "voided", "abandoned", "abnormally_terminated"].includes(procurement.status)) {
          throw new ConflictException("当前采购状态不允许撤销");
        }
        const actorRoles = await this.loadActorRoleKeys(tx, actorUserId, procurement.projectId);
        this.requireAnyRole(actorRoles, VOID_ROLES, "当前用户无权撤销零星采购");
        const reason = requiredText(reasonInput, "请填写采购撤销原因");
        const facts = await this.lockTerminationFacts(tx, procurement);
        this.assertNoFormalTerminationFacts(facts);
        await this.assertNoPendingLinkedReimbursement(tx, procurement.id, "撤销采购");
        const now = new Date();
        this.releaseResidualReservations(facts);
        await this.invalidateSafeChildren(
          tx,
          procurementId,
          facts,
          actorUserId,
          `采购撤销：${reason}`,
          now
        );
        if (procurement.currentVersionId) {
          await tx.spotProcurementVersion.update({ where: { id: procurement.currentVersionId }, data: { status: "invalidated" } });
          await tx.approvalInstance.updateMany({
            where: {
              businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.application,
              businessId: procurement.currentVersionId,
              status: {
                in: ["approval_pending", "in_progress", "returned_to_applicant"]
              }
            },
            data: { status: "cancelled" }
          });
        }
        await tx.spotProcurement.update({
          where: { id: procurementId },
          data: { status: "voided", voidedAt: now, voidedByUserId: actorUserId, voidReason: reason }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.void",
          businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.application,
          businessId: procurementId,
          metadata: { reason }
        });
        return { procurementId, status: "voided" };
      })
    );
  }

  requestAbnormalTermination(
    procurementId: string,
    actorUserId: string,
    input: RequestAbnormalTerminationDto
  ) {
    const reason = requiredText(input.reason, "请填写异常终止原因");
    return this.runWrite(() =>
      this.prisma.$transaction(async (tx) => {
        const procurement = await this.requireLockedProcurement(tx, procurementId);
        this.pilot.assertEnabled(procurement.projectId);
        this.assertAbnormalTerminationAllowed(procurement);
        const roles = await this.loadActorRoleKeys(
          tx,
          actorUserId,
          procurement.projectId
        );
        if (
          actorUserId !== procurement.handlerUserId &&
          !roles.some((role) =>
            ABNORMAL_TERMINATION_REQUEST_ROLES.has(role)
          )
        ) {
          throw new ForbiddenException(
            "只有采购经办人或物资主管可以发起异常终止"
          );
        }
        await this.requireActualPayment(tx, procurement.id);
        await this.assertNoPendingLinkedReimbursement(tx, procurement.id, "发起异常终止", {
          inFlightOnly: true
        });
        const existing = await this.lockAbnormalTermination(tx, procurement.id);
        if (existing) {
          if (
            existing.status === "requested" &&
            existing.requestedByUserId === actorUserId &&
            existing.reason === reason
          ) {
            return abnormalTerminationReadModel(existing);
          }
          if (existing.status === "rejected" || existing.status === "withdrawn") {
            const now = new Date();
            const reopened = await tx.spotProcurementAbnormalTermination.update({
              where: { id: existing.id },
              data: {
                status: "requested",
                reason,
                requestedByUserId: actorUserId,
                requestedAt: now,
                rejectedByUserId: null,
                rejectedAt: null,
                rejectionReason: null
              }
            });
            await this.audit.record(tx, {
              actorUserId,
              action: "spot_procurement.abnormal_termination.request",
              businessType: "spot_procurement_abnormal_termination",
              businessId: reopened.id,
              metadata: {
                procurementId: procurement.id,
                projectId: procurement.projectId,
                reason,
                reopenedFromStatus: existing.status
              }
            });
            return abnormalTerminationReadModel(reopened);
          }
          throw new ConflictException("当前采购已存在异常终止处理事实");
        }
        const termination =
          await tx.spotProcurementAbnormalTermination.create({
            data: {
              procurementId: procurement.id,
              status: "requested",
              reason,
              requestedByUserId: actorUserId
            }
          });
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.abnormal_termination.request",
          businessType: "spot_procurement_abnormal_termination",
          businessId: termination.id,
          metadata: {
            procurementId: procurement.id,
            projectId: procurement.projectId,
            reason
          }
        });
        return abnormalTerminationReadModel(termination);
      })
    );
  }

  confirmAbnormalTermination(
    procurementId: string,
    actorUserId: string,
    input: ConfirmAbnormalTerminationDto
  ) {
    if (input.confirmTermination !== true) {
      throw new BadRequestException("请明确确认异常终止本次零星采购");
    }
    return this.runWrite(async () => {
      const result = await this.prisma.$transaction(async (tx) => {
        const procurement = await this.requireLockedProcurement(tx, procurementId);
        this.pilot.assertEnabled(procurement.projectId);
        this.assertAbnormalTerminationAllowed(procurement);
        const roles = await this.loadActorRoleKeys(
          tx,
          actorUserId,
          procurement.projectId
        );
        this.requireAnyRole(
          roles,
          ABNORMAL_TERMINATION_CONFIRM_ROLES,
          "只有本项目财务主管可以确认异常终止"
        );
        await this.requireActualPayment(tx, procurement.id);
        await this.assertNoPendingLinkedReimbursement(tx, procurement.id, "确认异常终止", {
          inFlightOnly: true
        });
        const termination = await this.lockAbnormalTermination(tx, procurement.id);
        if (!termination || termination.status !== "requested") {
          throw new ConflictException("当前采购不存在待确认的异常终止申请");
        }
        const now = new Date();
        const confirmed =
          await tx.spotProcurementAbnormalTermination.updateMany({
            where: { id: termination.id, status: "requested" },
            data: {
              status: "confirmed",
              confirmedByUserId: actorUserId,
              confirmedAt: now
            }
          });
        if (confirmed.count !== 1) {
          throw new ConflictException("异常终止状态已变化，请刷新后重试");
        }
        const terminated = await tx.spotProcurement.updateMany({
          where: {
            id: procurement.id,
            status: "approved_in_progress",
            closedAt: null,
            voidedAt: null
          },
          data: { status: "abnormally_terminated" }
        });
        if (terminated.count !== 1) {
          throw new ConflictException("采购状态已变化，不能确认异常终止");
        }
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.abnormal_termination.confirm",
          businessType: "spot_procurement_abnormal_termination",
          businessId: termination.id,
          metadata: {
            procurementId: procurement.id,
            projectId: procurement.projectId,
            requestedByUserId: termination.requestedByUserId,
            reason: termination.reason,
            statusBefore: termination.status,
            statusAfter: "confirmed"
          }
        });
        return abnormalTerminationReadModel({
          ...termination,
          status: "confirmed",
          confirmedByUserId: actorUserId,
          confirmedAt: now
        });
      });
      if (this.archives) {
        const payments = await this.prisma.spotProcurementPayment.findMany({
          where: { procurementId },
          select: { id: true }
        });
        await Promise.all(
          payments.map((payment) =>
            this.archives!.tryCreateVersion(
              payment.id,
              actorUserId,
              "procurement.abnormal_termination.confirmed"
            )
          )
        );
      }
      return result;
    });
  }

  rejectAbnormalTermination(
    procurementId: string,
    actorUserId: string,
    input: RejectAbnormalTerminationDto
  ) {
    const rejectionReason = requiredText(input.reason, "请填写驳回异常终止的原因");
    return this.runWrite(() =>
      this.prisma.$transaction(async (tx) => {
        const procurement = await this.requireLockedProcurement(tx, procurementId);
        this.pilot.assertEnabled(procurement.projectId);
        this.assertAbnormalTerminationAllowed(procurement);
        const roles = await this.loadActorRoleKeys(
          tx,
          actorUserId,
          procurement.projectId
        );
        this.requireAnyRole(
          roles,
          ABNORMAL_TERMINATION_CONFIRM_ROLES,
          "只有本项目财务主管可以驳回异常终止申请"
        );
        const termination = await this.lockAbnormalTermination(tx, procurement.id);
        if (!termination || termination.status !== "requested") {
          throw new ConflictException("当前采购不存在待确认的异常终止申请");
        }
        const now = new Date();
        const rejected = await tx.spotProcurementAbnormalTermination.updateMany({
          where: { id: termination.id, status: "requested" },
          data: {
            status: "rejected",
            rejectedByUserId: actorUserId,
            rejectedAt: now,
            rejectionReason
          }
        });
        if (rejected.count !== 1) {
          throw new ConflictException("异常终止状态已变化，请刷新后重试");
        }
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.abnormal_termination.reject",
          businessType: "spot_procurement_abnormal_termination",
          businessId: termination.id,
          metadata: {
            procurementId: procurement.id,
            projectId: procurement.projectId,
            requestedByUserId: termination.requestedByUserId,
            rejectionReason,
            statusBefore: termination.status,
            statusAfter: "rejected"
          }
        });
        return abnormalTerminationReadModel({
          ...termination,
          status: "rejected",
          rejectedByUserId: actorUserId,
          rejectedAt: now,
          rejectionReason
        });
      })
    );
  }

  withdrawAbnormalTermination(
    procurementId: string,
    actorUserId: string,
    input?: WithdrawAbnormalTerminationDto
  ) {
    const withdrawReason = input?.reason?.trim() || "申请人主动撤回异常终止申请";
    return this.runWrite(() =>
      this.prisma.$transaction(async (tx) => {
        const procurement = await this.requireLockedProcurement(tx, procurementId);
        this.pilot.assertEnabled(procurement.projectId);
        this.assertAbnormalTerminationAllowed(procurement);
        const termination = await this.lockAbnormalTermination(tx, procurement.id);
        if (!termination || termination.status !== "requested") {
          throw new ConflictException("当前采购不存在待确认的异常终止申请");
        }
        const roles = await this.loadActorRoleKeys(
          tx,
          actorUserId,
          procurement.projectId
        );
        const canWithdraw =
          actorUserId === termination.requestedByUserId ||
          actorUserId === procurement.handlerUserId ||
          roles.some((role) => ABNORMAL_TERMINATION_REQUEST_ROLES.has(role));
        if (!canWithdraw) {
          throw new ForbiddenException("只有异常终止发起人、采购经办人或物资主管可以撤回异常终止申请");
        }
        const now = new Date();
        const withdrawn = await tx.spotProcurementAbnormalTermination.updateMany({
          where: { id: termination.id, status: "requested" },
          data: {
            status: "withdrawn",
            rejectedByUserId: actorUserId,
            rejectedAt: now,
            rejectionReason: withdrawReason
          }
        });
        if (withdrawn.count !== 1) {
          throw new ConflictException("异常终止状态已变化，请刷新后重试");
        }
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.abnormal_termination.withdraw",
          businessType: "spot_procurement_abnormal_termination",
          businessId: termination.id,
          metadata: {
            procurementId: procurement.id,
            projectId: procurement.projectId,
            requestedByUserId: termination.requestedByUserId,
            withdrawReason,
            statusBefore: termination.status,
            statusAfter: "withdrawn"
          }
        });
        return abnormalTerminationReadModel({
          ...termination,
          status: "withdrawn",
          rejectedByUserId: actorUserId,
          rejectedAt: now,
          rejectionReason: withdrawReason
        });
      })
    );
  }

  applicationTextSuggestions(actorUserId: string, projectId: string, keyword?: string) {
    return this.prisma.$transaction(async (tx) => {
      this.pilot.assertEnabled(projectId);
      await this.requireActiveProject(tx, projectId);
      const roles = await this.loadActorRoleKeys(tx, actorUserId, projectId);
      this.requireAnyRole(roles, CREATE_ROLES, "当前用户无权查看采购申请历史建议");
      const filter = optionalText(keyword);
      const rows = await tx.$queryRaw<Array<{
        applicationDepartment: string;
        applicationName: string;
        versionId: string;
      }>>(Prisma.sql`
        SELECT DISTINCT ON (
          version."applicationDepartmentSnapshot",
          version."applicationNameSnapshot"
        )
          version."applicationDepartmentSnapshot" AS "applicationDepartment",
          version."applicationNameSnapshot" AS "applicationName",
          version."id" AS "versionId"
        FROM "SpotProcurementVersion" version
        INNER JOIN "SpotProcurement" procurement
          ON procurement."id" = version."procurementId"
        WHERE procurement."projectId" = ${projectId}
          AND (${filter}::TEXT IS NULL
            OR version."applicationDepartmentSnapshot" ILIKE ${filter ? `%${filter}%` : null}
            OR version."applicationNameSnapshot" ILIKE ${filter ? `%${filter}%` : null})
        ORDER BY
          version."applicationDepartmentSnapshot",
          version."applicationNameSnapshot",
          version."createdAt" DESC,
          version."id" DESC
        LIMIT 20
      `);
      return rows;
    });
  }

  private requireDraftRevision(version: Pick<VersionLockRow, "id" | "requestProtocolVersion" | "draftRevision">, input: {expectedDraftRevision?: number; expectedVersionId?: string}) {
    if (version.requestProtocolVersion === 2 && (input.expectedVersionId !== version.id || !Number.isSafeInteger(input.expectedDraftRevision) || input.expectedDraftRevision !== version.draftRevision))
      throw new ConflictException("采购草稿已更新或版本已变化，请保留当前填写并核对服务器最新内容后再保存或提交");
  }

  private requirePreparedProtocol(version: Pick<VersionLockRow, "requestProtocolVersion">, prepared: PreparedDraft) {
    if (version.requestProtocolVersion !== 2 && (prepared.estimatedTotalAmount !== null || prepared.lines.some(line => line.estimatedUnitPrice !== null || line.estimatedAmount !== null)))
      throw new BadRequestException("旧版申请不接受新预计金额字段，请保留原单资料");
    if (version.requestProtocolVersion !== 2 && (prepared.requestedArrivalAt === null || prepared.lines.some(line => line.quantity === null || line.unit === null)))
      throw new BadRequestException("旧版申请仍需完整日期、单位和数量，请保留原单资料");
  }

  private requestQuantity(value: string | null | undefined) {
    try { const text = normalizeBusinessQuantity(value ?? null); if (text === null) return null;
      const quantity = new Prisma.Decimal(text); if (!quantity.greaterThan(0)) throw new Error("数量已知时须大于0，未知请留空"); return quantity;
    } catch (error) { throw new BadRequestException(error instanceof Error ? error.message : "数量格式不正确"); }
  }

  private estimateDecimal(value: string | null | undefined) {
    try { const amount = normalizeBusinessAmount(value ?? null); return amount === null ? null : new Prisma.Decimal(amount); }
    catch (error) { throw new BadRequestException(error instanceof Error ? error.message : "预计金额格式不正确"); }
  }

  private async prepareDraft(
    tx: Prisma.TransactionClient,
    input: SpotProcurementDraftDto,
    purchaser: PurchaserSnapshot,
    allowedAttachmentUploaderUserIds: ReadonlySet<string>,
    preauthorizedAttachmentFileIds: ReadonlySet<string>
  ): Promise<PreparedDraft> {
    const requestedArrivalAt = input.requestedArrivalAt ? new Date(input.requestedArrivalAt) : null;
    if (requestedArrivalAt && Number.isNaN(requestedArrivalAt.getTime())) {
      throw new BadRequestException("要求采购到位日期格式不正确");
    }
    const attachments = input.attachments ?? [];
    const uploaderByFileId = await this.requireActiveFiles(
      tx,
      attachments,
      allowedAttachmentUploaderUserIds,
      preauthorizedAttachmentFileIds
    );
    return {
      applicationDepartment: optionalText(input.applicationDepartment) ?? purchaser.departmentName,
      applicationName: optionalText(input.applicationName) ?? purchaser.name,
      requestedArrivalAt,
      estimatedTotalAmount: this.estimateDecimal(input.estimatedTotalAmount),
      purchaser,
      reason: optionalText(input.reason) ?? "",
      note: optionalText(input.note),
      lines: input.lines.map((line, index) => ({
        sortOrder: index + 1,
        materialName: requiredText(line.materialName, "材料名称不能为空"),
        specification: optionalText(line.specification),
        unit: optionalText(line.unit),
        quantity: this.requestQuantity(line.quantity),
        estimatedUnitPrice: this.estimateDecimal(line.estimatedUnitPrice),
        estimatedAmount: line.estimatedAmount != null ? this.estimateDecimal(line.estimatedAmount) : this.estimateDecimal(calculateBusinessLineAmount(line.quantity ?? null, line.estimatedUnitPrice ?? null)),
        note: optionalText(line.note)
      })),
      attachments: attachments.map((attachment) => ({
        fileId: attachment.fileId,
        category: attachment.category,
        uploadedByUserId: uploaderByFileId.get(attachment.fileId) ?? purchaser.userId
      }))
    };
  }

  private versionCreateData(
    procurementId: string,
    versionNo: number,
    status: string,
    prepared: PreparedDraft,
    createdByUserId: string
  ) {
    return {
      procurementId,
      requestProtocolVersion: 2,
      draftRevision: 1,
      versionNo,
      status,
      reason: prepared.reason,
      note: prepared.note,
      supplierPartyId: null,
      supplierKey: null,
      supplierNameSnapshot: null,
      handlerUserId: prepared.purchaser.userId,
      applicationDepartmentSnapshot: prepared.applicationDepartment,
      applicationNameSnapshot: prepared.applicationName,
      purchaserNameSnapshot: prepared.purchaser.name,
      purchaserDepartmentId: prepared.purchaser.departmentId,
      purchaserDepartmentNameSnapshot: prepared.purchaser.departmentName,
      requestedArrivalAt: prepared.requestedArrivalAt,
      estimatedTotalAmount: prepared.estimatedTotalAmount,
      totalAmountCents: null,
      createdByUserId
    };
  }

  private versionUpdateData(prepared: PreparedDraft) {
    return {
      reason: prepared.reason,
      note: prepared.note,
      applicationDepartmentSnapshot: prepared.applicationDepartment,
      applicationNameSnapshot: prepared.applicationName,
      requestedArrivalAt: prepared.requestedArrivalAt,
      estimatedTotalAmount: prepared.estimatedTotalAmount
    };
  }

  private async storedDraft(
    tx: Prisma.TransactionClient,
    version: VersionLockRow,
    frozenFacts?: FrozenVersionFacts
  ): Promise<SpotProcurementDraftDto> {
    const { lines, attachments } =
      frozenFacts ?? (await this.loadFrozenVersionFacts(tx, version.id));
    return {
      applicationDepartment: version.applicationDepartmentSnapshot,
      applicationName: version.applicationNameSnapshot,
      requestedArrivalAt: version.requestedArrivalAt?.toISOString() ?? null,
      estimatedTotalAmount: version.estimatedTotalAmount?.toString() ?? null,
      reason: version.reason,
      note: version.note,
      lines: lines.map((line) => ({
        materialName: line.materialName,
        specification: line.specification ?? undefined,
        unit: line.unit,
        quantity: line.quantity?.toString() ?? null,
        estimatedUnitPrice: line.estimatedUnitPrice?.toString() ?? null,
        estimatedAmount: line.estimatedAmount?.toString() ?? null,
        note: line.note ?? undefined
      })),
      attachments: attachments.map((attachment) => ({
        fileId: attachment.fileId,
        category: attachment.category as SpotProcurementAttachmentDto["category"]
      }))
    };
  }

  private async createRevisionFromVersion(
    tx: Prisma.TransactionClient,
    procurement: ProcurementLockRow,
    source: VersionLockRow,
    actorUserId: string,
    sourceStatus: "returned" | "withdrawn",
    changeReason: string,
    frozenFacts: FrozenVersionFacts
  ): Promise<VersionLockRow> {
    const { lines, attachments } = frozenFacts;
    await tx.spotProcurementVersion.update({ where: { id: source.id }, data: { status: sourceStatus } });
    const version = await tx.spotProcurementVersion.create({
      data: {
        procurementId: procurement.id,
        versionNo: source.versionNo + 1,
        requestProtocolVersion: source.requestProtocolVersion ?? 1,
        status: "draft",
        reason: source.reason,
        note: source.note,
        supplierPartyId: null,
        supplierKey: null,
        supplierNameSnapshot: null,
        handlerUserId: source.handlerUserId,
        applicationDepartmentSnapshot: source.applicationDepartmentSnapshot,
        applicationNameSnapshot: source.applicationNameSnapshot,
        purchaserNameSnapshot: source.purchaserNameSnapshot,
        purchaserDepartmentId: source.purchaserDepartmentId,
        purchaserDepartmentNameSnapshot: source.purchaserDepartmentNameSnapshot,
        requestedArrivalAt: source.requestedArrivalAt,
        estimatedTotalAmount: source.estimatedTotalAmount,
        totalAmountCents: null,
        changeReason,
        changeSummary: { changes: [] },
        createdByUserId: actorUserId
      }
    });
    if (lines.length) {
      await tx.spotProcurementLine.createMany({
        data: lines.map((line) => ({
          versionId: version.id,
          sortOrder: line.sortOrder,
          materialName: line.materialName,
          specification: line.specification,
          unit: line.unit,
          quantity: line.quantity,
          estimatedUnitPrice: line.estimatedUnitPrice,
          estimatedAmount: line.estimatedAmount,
          invoiceMode: null,
          invoiceType: null,
          vatRateOptionId: null,
          vatRateValueSnapshot: null,
          vatRateLabelSnapshot: null,
          unitPrice: null,
          amountCents: null,
          usageLocation: null,
          note: line.note
        }))
      });
    }
    if (attachments.length) {
      await tx.spotProcurementAttachment.createMany({
        data: attachments.map((attachment) => ({
          versionId: version.id,
          fileId: attachment.fileId,
          category: attachment.category,
          uploadedByUserId: attachment.uploadedByUserId
        }))
      });
    }
    await tx.spotProcurement.update({
      where: { id: procurement.id },
      data: { currentVersionId: version.id, status: "draft", approvedAmountCents: null, actualCostCents: null }
    });
    return version as unknown as VersionLockRow;
  }

  private async replaceVersionFacts(tx: Prisma.TransactionClient, versionId: string, prepared: PreparedDraft) {
    await tx.spotProcurementLine.deleteMany({ where: { versionId } });
    await tx.spotProcurementLine.createMany({
      data: prepared.lines.map((line) => ({
        versionId,
        ...line,
        invoiceMode: null,
        invoiceType: null,
        vatRateOptionId: null,
        vatRateValueSnapshot: null,
        vatRateLabelSnapshot: null,
        unitPrice: null,
        amountCents: null,
        usageLocation: null
      }))
    });
    await tx.spotProcurementAttachment.deleteMany({ where: { versionId } });
    if (prepared.attachments.length) {
      await tx.spotProcurementAttachment.createMany({
        data: prepared.attachments.map((attachment) => ({ versionId, ...attachment }))
      });
    }
  }

  private async loadFrozenVersionFacts(
    tx: Prisma.TransactionClient,
    versionId: string
  ): Promise<FrozenVersionFacts> {
    const [lines, attachments] = await Promise.all([
      tx.spotProcurementLine.findMany({ where: { versionId }, orderBy: { sortOrder: "asc" } }),
      tx.spotProcurementAttachment.findMany({ where: { versionId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })
    ]);
    return { lines, attachments };
  }

  private async freezeApplicationEntrySnapshots(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    procurement: ProcurementLockRow,
    version: VersionLockRow,
    facts: FrozenVersionFacts
  ) {
    const target = (entityType: string, entityId: string) => ({
      projectId: procurement.projectId,
      entityType,
      entityId
    });
    await this.entryTransactions!.freezeSubmissionSnapshotInTransaction(
      tx,
      actorUserId,
      {
        sceneKey: version.requestProtocolVersion === 2 ? "spot_procurement.request_v2" : "spot_procurement.application",
        definitionVersion: 1,
        expectedRevision: 0,
        operation: "edit",
        target: target("spot_procurement_version", version.id),
        values: {
          applicationDepartment: version.applicationDepartmentSnapshot,
          applicationName: version.applicationNameSnapshot,
          requestedArrivalAt: version.requestedArrivalAt?.toISOString().slice(0, 10) ?? null,
          reason: version.reason,
          note: version.note,
          ...(version.requestProtocolVersion === 2 ? { estimatedTotalAmount: version.estimatedTotalAmount?.toString() ?? null } : {})
        }
      }
    );
    for (const line of facts.lines) {
      await this.entryTransactions!.freezeSubmissionSnapshotInTransaction(
        tx,
        actorUserId,
        {
          sceneKey: version.requestProtocolVersion === 2 ? "spot_procurement.request_line_v2" : "spot_procurement.application_line",
          definitionVersion: 1,
          expectedRevision: 0,
          operation: "edit",
          target: target("spot_procurement_line", line.id),
          values: {
            materialName: line.materialName,
            specification: line.specification,
            unit: line.unit,
            quantity: line.quantity?.toString() ?? null,
        ...(version.requestProtocolVersion === 2 ? { estimatedUnitPrice: line.estimatedUnitPrice?.toString() ?? null, estimatedAmount: line.estimatedAmount?.toString() ?? null } : {}),
            note: line.note
          }
        }
      );
    }
  }

  private async validateApplicationEntryDraft(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    procurement: ProcurementLockRow,
    version: VersionLockRow,
    facts: FrozenVersionFacts,
    requestedVersions?: { application: number; line: number }
  ) {
    if (!this.entryDefinitions) {
      throw new ConflictException("零采统一填写校验服务未启用");
    }
    const applicationDefinition = BUSINESS_ENTRY_DEFINITION_REGISTRY.getSceneDefinition(
      version.requestProtocolVersion === 2 ? "spot_procurement.request_v2" : "spot_procurement.application"
    );
    const lineDefinition = BUSINESS_ENTRY_DEFINITION_REGISTRY.getSceneDefinition(
      version.requestProtocolVersion === 2 ? "spot_procurement.request_line_v2" : "spot_procurement.application_line"
    );
    if (requestedVersions && (
      requestedVersions.application !== applicationDefinition.version ||
      requestedVersions.line !== lineDefinition.version
    )) {
      throw new ConflictException("零采填写定义已更新，请刷新后重试");
    }
    const validate = async (
      sceneKey: "spot_procurement.application" | "spot_procurement.application_line" | "spot_procurement.request_v2" | "spot_procurement.request_line_v2",
      definitionVersion: number,
      entityType: "spot_procurement_version" | "spot_procurement_line",
      entityId: string,
      values: Record<string, unknown>
    ) => {
      const result = await this.entryDefinitions!.validateDraftInTransaction(
        tx,
        sceneKey,
        procurement.projectId,
        actorUserId,
        {
          definitionVersion,
          operation: "edit",
          target: { entityType, entityId },
          values
        }
      );
      if (!result.valid) {
        throw new BadRequestException({
          message: "零采草稿未通过统一填写校验",
          errors: result.errors
        });
      }
    };
    await validate(
      version.requestProtocolVersion === 2 ? "spot_procurement.request_v2" : "spot_procurement.application",
      applicationDefinition.version,
      "spot_procurement_version",
      version.id,
      {
        applicationDepartment: version.applicationDepartmentSnapshot,
        applicationName: version.applicationNameSnapshot,
        requestedArrivalAt: version.requestedArrivalAt?.toISOString().slice(0, 10) ?? null,
        reason: version.reason,
        note: version.note,
        ...(version.requestProtocolVersion === 2 ? { estimatedTotalAmount: version.estimatedTotalAmount?.toString() ?? null } : {})
      }
    );
    for (const line of facts.lines) {
      await validate(
        version.requestProtocolVersion === 2 ? "spot_procurement.request_line_v2" : "spot_procurement.application_line",
        lineDefinition.version,
        "spot_procurement_line",
        line.id,
        {
          materialName: line.materialName,
          specification: line.specification,
          unit: line.unit,
          quantity: line.quantity?.toString() ?? null,
        ...(version.requestProtocolVersion === 2 ? { estimatedUnitPrice: line.estimatedUnitPrice?.toString() ?? null, estimatedAmount: line.estimatedAmount?.toString() ?? null } : {}),
          note: line.note
        }
      );
    }
  }

  private async requireCanonicalRealApplicationFacts(
    tx: Prisma.TransactionClient,
    procurement: ProcurementLockRow,
    version: VersionLockRow,
    options: { requireNoDownstreamFacts?: boolean } = {}
  ): Promise<FrozenVersionFacts> {
    if (version.requestProtocolVersion !== undefined && ![1, 2].includes(version.requestProtocolVersion)) throw new ConflictException("申请版本暂不支持，请联系管理员核对");
    const facts = await this.loadFrozenVersionFacts(tx, version.id);
    const hasLegacyRootFacts = [
      procurement.supplierPartyId,
      procurement.supplierKey,
      procurement.supplierNameSnapshot,
      procurement.approvedAmountCents,
      procurement.actualCostCents
    ].some((value) => value !== null);
    const hasLegacyVersionFacts = [
      version.supplierPartyId,
      version.supplierKey,
      version.supplierNameSnapshot,
      version.totalAmountCents
    ].some((value) => value !== null);
    const hasLegacyLineFacts = facts.lines.some((line) =>
      [
        line.invoiceMode,
        line.invoiceType,
        line.vatRateOptionId,
        line.vatRateValueSnapshot,
        line.vatRateLabelSnapshot,
        line.unitPrice,
        line.amountCents,
        line.usageLocation
      ].some((value) => value !== null)
    );
    if (
      hasLegacyRootFacts ||
      hasLegacyVersionFacts ||
      hasLegacyLineFacts
    ) {
      throw new ConflictException(
        "当前采购申请包含旧版供应商、金额或票税字段，新版流程仅支持只读，请联系管理员处理"
      );
    }
    if (
      facts.lines.length < 1 ||
      procurement.handlerUserId !== version.handlerUserId
    ) {
      throw new ConflictException(
        "当前采购申请的新版表单事实不完整，暂不支持办理，请联系管理员处理"
      );
    }
    if (version.requestProtocolVersion !== 2 && (version.requestedArrivalAt === null || facts.lines.some(line => line.quantity === null || line.unit === null))) {
      throw new ConflictException("旧版申请资料不完整，请保留原单并联系管理员核对");
    }
    if (options.requireNoDownstreamFacts) {
      const [payments, receipt] = await Promise.all([
        tx.spotProcurementPayment.findMany({
          where: { procurementId: procurement.id },
          select: { id: true },
          take: 1
        }),
        tx.spotProcurementReceipt.findUnique({
          where: { procurementId: procurement.id },
          select: { id: true }
        })
      ]);
      if (payments.length > 0 || receipt) {
        throw new ConflictException(
          "当前采购申请已存在付款或收货事实，不能继续修改当前申请"
        );
      }
    }
    return facts;
  }

  private async requireActiveFiles(
    tx: Prisma.TransactionClient,
    attachments: SpotProcurementAttachmentDto[],
    allowedUploaderUserIds: ReadonlySet<string>,
    preauthorizedFileIds: ReadonlySet<string>
  ) {
    const fileIds = attachments.map((attachment) => attachment.fileId);
    if (new Set(fileIds).size !== fileIds.length) throw new BadRequestException("同一采购版本不能重复引用同一附件");
    if (!fileIds.length) return new Map<string, string>();
    const files = await tx.fileObject.findMany({
      where: { id: { in: fileIds } },
      select: { id: true, storageStatus: true, uploadedByUserId: true }
    });
    if (files.length !== fileIds.length || files.some((file) => file.storageStatus !== "active")) {
      throw new BadRequestException("采购附件不存在或已失效，请重新上传");
    }
    if (files.some((file) => !preauthorizedFileIds.has(file.id) && !allowedUploaderUserIds.has(file.uploadedByUserId))) {
      throw new ForbiddenException("采购附件必须由采购人或本次操作人上传");
    }
    return new Map(files.map((file) => [file.id, file.uploadedByUserId]));
  }

  private async requireCurrentPurchaser(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    _projectId: string,
    actorRoles: RoleKey[]
  ): Promise<PurchaserSnapshot> {
    this.requireAnyRole(await currentSpotMaterialRoleKeys(tx, actorUserId, actorRoles), CREATE_ROLES, "采购人必须是本项目物资员或当前公司物资主管");
    const user = await tx.user.findUnique({
      where: { id: actorUserId },
      select: { id: true, name: true, departmentId: true, isActive: true }
    });
    if (!user?.isActive) throw new BadRequestException("采购人不存在或已停用");
    const department = user.departmentId
      ? await tx.department.findUnique({ where: { id: user.departmentId }, select: { name: true, isActive: true } })
      : null;
    if (department && !department.isActive) throw new BadRequestException("采购人所属部门已停用");
    return {
      userId: user.id,
      name: requiredText(user.name, "采购人姓名不能为空"),
      departmentId: user.departmentId,
      departmentName: department?.name ?? "未分配部门"
    };
  }

  private async requireFrozenPurchaser(
    tx: Prisma.TransactionClient,
    version: VersionLockRow,
    actorUserId: string,
    projectId: string,
    actorRoles: RoleKey[]
  ) {
    if (version.handlerUserId !== actorUserId) throw new ForbiddenException("只有原采购人可以修改并提交采购");
    await this.requireCurrentPurchaser(tx, actorUserId, projectId, actorRoles);
    return {
      userId: version.handlerUserId,
      name: version.purchaserNameSnapshot,
      departmentId: version.purchaserDepartmentId,
      departmentName: version.purchaserDepartmentNameSnapshot
    };
  }

  private async requireActiveProject(tx: Prisma.TransactionClient, projectId: string, lock = false) {
    if (lock) await lockMasterDataRow(tx, "Project", projectId);
    const project = await tx.project.findUnique({ where: { id: projectId }, select: { id: true, isActive: true } });
    if (!project) throw new NotFoundException("采购项目不存在");
    if (!project.isActive) throw new BadRequestException("采购项目已停用");
  }

  private async lockTerminationFacts(
    tx: Prisma.TransactionClient,
    procurement: ProcurementLockRow
  ): Promise<TerminationFacts> {
    const versions = await tx.$queryRaw<AbandonmentVersionRow[]>(Prisma.sql`
      SELECT "id", "submittedAt"
      FROM "SpotProcurementVersion"
      WHERE "procurementId" = ${procurement.id}
      ORDER BY "id"
      FOR UPDATE
    `);
    const payments = await tx.$queryRaw<AbandonmentPaymentRow[]>(Prisma.sql`
      SELECT "id", "status", "submittedAt", "supplierBalanceAmountCents"
      FROM "SpotProcurementPayment"
      WHERE "procurementId" = ${procurement.id}
      ORDER BY "id"
      FOR UPDATE
    `);
    const versionIds = versions.map((version) => version.id);
    const paymentIds = payments.map((payment) => payment.id);
    const approvals = await tx.$queryRaw<AbandonmentApprovalRow[]>(Prisma.sql`
      SELECT "id", "businessType", "status"
      FROM "ApprovalInstance"
      WHERE
        ("businessType" = ${SPOT_PROCUREMENT_BUSINESS_TYPES.application}
          AND "businessId" IN (${Prisma.join(versionIds)}))
        ${paymentIds.length
          ? Prisma.sql`OR ("businessType" = ${SPOT_PROCUREMENT_BUSINESS_TYPES.payment}
              AND "businessId" IN (${Prisma.join(paymentIds)}))`
          : Prisma.empty}
      ORDER BY "id"
      FOR UPDATE
    `);
    const approvalIds = approvals.map((approval) => approval.id);
    const approvalActions = approvalIds.length
      ? await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT "id"
          FROM "ApprovalActionLog"
          WHERE "approvalInstanceId" IN (${Prisma.join(approvalIds)})
          ORDER BY "id"
          FOR UPDATE
        `)
      : [];
    const reservations = paymentIds.length
      ? await tx.$queryRaw<AbandonmentReservationRow[]>(Prisma.sql`
          SELECT "accountId", "paymentId", "amountCents", "releasedAmountCents", "status"
          FROM "SupplierBalanceReservation"
          WHERE "paymentId" IN (${Prisma.join(paymentIds)})
          ORDER BY "paymentId"
          FOR UPDATE
        `)
      : [];
    const reservationAccountIds = [...new Set(
      reservations.map((reservation) => reservation.accountId)
    )].sort();
    if (reservationAccountIds.length) {
      await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT "id"
        FROM "SupplierBalanceAccount"
        WHERE "id" IN (${Prisma.join(reservationAccountIds)})
        ORDER BY "id"
        FOR UPDATE
      `);
    }
    const executions = paymentIds.length
      ? await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT "id"
          FROM "SpotProcurementPaymentExecution"
          WHERE "paymentId" IN (${Prisma.join(paymentIds)})
          ORDER BY "id"
          FOR UPDATE
        `)
      : [];
    const receipts = await tx.$queryRaw<AbandonmentReceiptRow[]>(Prisma.sql`
      SELECT "id", "status", "currentRevisionNo", "firstSubmittedAt",
        "submittedAt", "invalidatedAt"
      FROM "SpotProcurementReceipt"
      WHERE "procurementId" = ${procurement.id}
      FOR UPDATE
    `);
    const receipt = receipts[0] ?? null;
    if (receipt) {
      await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT "id"
        FROM "SpotProcurementReceiptRevision"
        WHERE "receiptId" = ${receipt.id}
          AND "revisionNo" = ${receipt.currentRevisionNo}
        FOR UPDATE
      `);
    }
    const delegations = receipt
      ? await tx.$queryRaw<Array<{ id: string; revokedAt: Date | null }>>(Prisma.sql`
          SELECT "id", "revokedAt"
          FROM "SpotProcurementReceiptDelegation"
          WHERE "receiptId" = ${receipt.id}
          ORDER BY "id"
          FOR UPDATE
        `)
      : [];
    const reviews = receipt
      ? await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT "id"
          FROM "SpotProcurementReceiptReview"
          WHERE "receiptId" = ${receipt.id}
          ORDER BY "id"
          FOR UPDATE
        `)
      : [];
    const discrepancies = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id"
      FROM "SpotProcurementDiscrepancy"
      WHERE "procurementId" = ${procurement.id}
      ORDER BY "id"
      FOR UPDATE
    `);
    const refunds = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id"
      FROM "SpotProcurementRefund"
      WHERE "procurementId" = ${procurement.id}
      ORDER BY "id"
      FOR UPDATE
    `);
    const paymentArchives = paymentIds.length
      ? await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT "id"
          FROM "SpotProcurementPaymentArchive"
          WHERE "paymentId" IN (${Prisma.join(paymentIds)})
          ORDER BY "id"
          FOR UPDATE
        `)
      : [];
    const archiveBusinessIds = [...versionIds, ...paymentIds, procurement.id];
    const archiveRecords = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id"
      FROM "ArchiveRecord"
      WHERE "businessId" IN (${Prisma.join(archiveBusinessIds)})
      ORDER BY "id"
      FOR UPDATE
    `);
    return {
      versions,
      payments,
      approvals,
      approvalActionCount: approvalActions.length,
      reservations,
      executionCount: executions.length,
      receipt,
      activeDelegationIds: delegations
        .filter((delegation) => delegation.revokedAt === null)
        .map((delegation) => delegation.id),
      receiptReviewCount: reviews.length,
      discrepancyCount: discrepancies.length,
      refundCount: refunds.length,
      archiveCount: paymentArchives.length + archiveRecords.length
    };
  }

  private async assertNoPendingLinkedReimbursement(
    tx: Prisma.TransactionClient,
    procurementId: string,
    actionLabel: string,
    options?: { inFlightOnly?: boolean }
  ): Promise<void> {
    const blockingStatuses = options?.inFlightOnly
      ? ["approval_pending", "approved_pending_payment", "partially_paid"]
      : [
          "approval_pending",
          "approved_pending_payment",
          "partially_paid",
          "paid",
          "offset_completed"
        ];
    const pendingLegacyCount =
      typeof tx.expenseClaim?.count === "function"
        ? await tx.expenseClaim.count({
            where: {
              spotProcurementId: procurementId,
              status: { in: blockingStatuses }
            }
          })
        : 0;
    const pendingLinkedCount =
      typeof (tx as { expenseClaimProcurementLink?: { count?: unknown } }).expenseClaimProcurementLink?.count === "function"
        ? await tx.expenseClaimProcurementLink.count({
            where: {
              spotProcurementId: procurementId,
              isActive: true,
              expenseClaim: {
                status: { in: blockingStatuses }
              }
            }
          })
        : 0;
    if (pendingLegacyCount > 0 || pendingLinkedCount > 0) {
      throw new ConflictException(
        options?.inFlightOnly
          ? `当前仍有审批中、已批待付或部分实付的零星材料垫付报销，不能${actionLabel}`
          : `当前仍有审批中或已生效的零星材料垫付报销，不能${actionLabel}`
      );
    }
  }

  private assertNoFormalTerminationFacts(facts: TerminationFacts) {
    const paymentApprovalIds = new Set(
      facts.approvals
        .filter(
          (approval) =>
            approval.businessType === SPOT_PROCUREMENT_BUSINESS_TYPES.payment
        )
        .map((approval) => approval.id)
    );
    if (
      facts.payments.some(
        (payment) =>
          payment.submittedAt !== null ||
          !["draft", "invalidated"].includes(payment.status)
      ) ||
      paymentApprovalIds.size > 0
    ) {
      throw new ConflictException("采购已形成正式付款申请，不能放弃或撤销");
    }
    if (facts.executionCount > 0) {
      throw new ConflictException("采购已发生实际付款历史，不能放弃或撤销");
    }
    if (facts.reservations.some((reservation) => reservation.status === "executed")) {
      throw new ConflictException("采购已执行供应商余额抵扣，不能放弃或撤销");
    }
    if (
      facts.receipt &&
      facts.receipt.invalidatedAt === null &&
      (facts.receipt.firstSubmittedAt !== null ||
        facts.receipt.submittedAt !== null ||
        facts.receipt.status !== "draft")
    ) {
      throw new ConflictException("采购收货单已提交或生效，不能放弃或撤销");
    }
    if (facts.receiptReviewCount > 0) {
      throw new ConflictException("采购已有收货复核历史，不能放弃或撤销");
    }
    if (facts.discrepancyCount > 0) {
      throw new ConflictException("采购已形成收货差异事实，不能放弃或撤销");
    }
    if (facts.refundCount > 0) {
      throw new ConflictException("采购已形成退款事实，不能放弃或撤销");
    }
    if (facts.archiveCount > 0) {
      throw new ConflictException("采购已形成归档证据，不能放弃或撤销");
    }
  }

  private releaseResidualReservations(facts: TerminationFacts) {
    for (const reservation of facts.reservations) {
      const remaining = reservation.amountCents - reservation.releasedAmountCents;
      if (reservation.status !== "reserved" || remaining <= 0n) continue;
      throw new ConflictException("供应商余额预留信息异常，请联系财务处理");
    }
  }

  private async invalidateSafeChildren(
    tx: Prisma.TransactionClient,
    procurementId: string,
    facts: TerminationFacts,
    actorUserId: string,
    reason: string,
    now: Date
  ) {
    const draftPaymentIds = facts.payments
      .filter((payment) => payment.status === "draft")
      .map((payment) => payment.id);
    if (draftPaymentIds.length) {
      await tx.spotProcurementPayment.updateMany({
        where: { id: { in: draftPaymentIds }, status: "draft", submittedAt: null },
        data: {
          status: "invalidated",
          invalidatedAt: now,
          invalidatedByUserId: actorUserId,
          invalidatedReason: reason
        }
      });
    }
    if (facts.receipt && facts.receipt.invalidatedAt === null) {
      await tx.spotProcurementReceipt.updateMany({
        where: {
          id: facts.receipt.id,
          procurementId,
          status: "draft",
          firstSubmittedAt: null,
          submittedAt: null,
          invalidatedAt: null
        },
        data: {
          status: "invalidated",
          invalidatedAt: now,
          invalidatedByUserId: actorUserId,
          invalidationReason: reason
        }
      });
      if (facts.activeDelegationIds.length) {
        await tx.spotProcurementReceiptDelegation.updateMany({
          where: { id: { in: facts.activeDelegationIds }, revokedAt: null },
          data: {
            revokedAt: now,
            revokedByUserId: actorUserId,
            revocationReason: reason
          }
        });
      }
    }
  }

  private async requireDraftOwnerRole(tx: Prisma.TransactionClient, procurement: ProcurementLockRow, actorUserId: string) {
    if (actorUserId !== procurement.applicantUserId || actorUserId !== procurement.handlerUserId) {
      throw new ForbiddenException("只有采购人可以修改并提交采购");
    }
    const roles = await this.loadActorRoleKeys(tx, actorUserId, procurement.projectId);
    this.requireAnyRole(await currentSpotMaterialRoleKeys(tx, actorUserId, roles), CREATE_ROLES, "当前用户不再具备采购创建岗位");
    return roles;
  }

  private async requireDraftHandlerRole(
    tx: Prisma.TransactionClient,
    procurement: ProcurementLockRow,
    actorUserId: string
  ) {
    if (actorUserId !== procurement.handlerUserId) {
      throw new ForbiddenException("只有当前采购经办人可以放弃采购草稿");
    }
    const roles = await this.loadActorRoleKeys(
      tx,
      actorUserId,
      procurement.projectId
    );
    this.requireAnyRole(await currentSpotMaterialRoleKeys(tx, actorUserId, roles), CREATE_ROLES, "当前经办人不再具备物资岗位");
  }

  private assertEditableDraft(procurement: ProcurementLockRow, version: VersionLockRow) {
    if (procurement.status !== "draft" || version.status !== "draft") {
      throw new ConflictException("当前采购版本不是可编辑草稿");
    }
  }

  private async requireLockedProcurement(tx: Prisma.TransactionClient, procurementId: string) {
    const rows = await tx.$queryRaw<Array<ProcurementLockRow>>(Prisma.sql`
      SELECT "id", "projectId", "code", "applicantUserId", "handlerUserId", "currentVersionId", "status", "closedAt",
        "closedByUserId", "closeNote",
        "supplierPartyId", "supplierKey", "supplierNameSnapshot", "approvedAmountCents", "actualCostCents",
        "abandonedAt", "abandonedByUserId", "abandonReason"
      FROM "SpotProcurement" WHERE "id" = ${procurementId} LIMIT 1 FOR UPDATE
    `);
    if (!rows[0]) throw new NotFoundException("零星采购不存在");
    return rows[0];
  }

  private assertAbnormalTerminationAllowed(procurement: ProcurementLockRow) {
    if (procurement.status === "closed") {
      throw new ConflictException("零星采购已经正常完成，不能异常终止");
    }
    if (procurement.status === "abnormally_terminated") {
      throw new ConflictException("零星采购已经异常终止");
    }
    if (procurement.status === "voided") {
      throw new ConflictException("已撤销的零星采购不能异常终止");
    }
    if (procurement.status !== "approved_in_progress") {
      throw new ConflictException("当前采购状态不允许异常终止");
    }
  }

  private async requireActualPayment(
    tx: Prisma.TransactionClient,
    procurementId: string
  ) {
    const payments = await tx.spotProcurementPayment.findMany({
      where: { procurementId },
      select: { id: true, status: true }
    });
    if (!payments.length) {
      throw new ConflictException("采购尚未发生真实付款，不能异常终止");
    }
    const execution =
      await tx.spotProcurementPaymentExecution.findFirst({
        where: {
          paymentId: { in: payments.map((payment) => payment.id) },
          voidedAt: null
        },
        select: { id: true }
      });
    if (!execution) {
      throw new ConflictException("采购尚未发生真实付款，不能异常终止");
    }
    const inFlightPayment = payments.find(
      (payment) =>
        payment.status === "approval_pending" ||
        payment.status === "approved_pending_payment" ||
        payment.status === "partially_paid"
    );
    if (inFlightPayment) {
      if (inFlightPayment.status === "partially_paid") {
        throw new ConflictException(
          "当前采购存在部分实付的付款申请，请先完成剩余实付或办理差额取消/核销后再异常终止"
        );
      }
      throw new ConflictException(
        "当前采购存在审批中或已批待付的付款申请，请先撤回、驳回或作废后再异常终止"
      );
    }
  }

  private async lockAbnormalTermination(
    tx: Prisma.TransactionClient,
    procurementId: string
  ) {
    const rows = await tx.$queryRaw<AbnormalTerminationLockRow[]>(Prisma.sql`
      SELECT
        "id", "procurementId", "status", "reason", "requestedByUserId",
        "requestedAt", "confirmedByUserId", "confirmedAt",
        "rejectedByUserId", "rejectedAt", "rejectionReason"
      FROM "SpotProcurementAbnormalTermination"
      WHERE "procurementId" = ${procurementId}
      LIMIT 1
      FOR UPDATE
    `);
    return rows[0] ?? null;
  }

  private async requireLockedCurrentVersion(tx: Prisma.TransactionClient, procurement: ProcurementLockRow) {
    if (!procurement.currentVersionId) throw new ConflictException("零星采购缺少当前版本");
    const rows = await tx.$queryRaw<Array<VersionLockRow>>(Prisma.sql`
      SELECT
        "id", "procurementId", "versionNo", "status", "reason", "note",
        "supplierPartyId", "supplierKey", "supplierNameSnapshot", "handlerUserId",
        "applicationDepartmentSnapshot", "applicationNameSnapshot", "purchaserNameSnapshot",
        "purchaserDepartmentId", "purchaserDepartmentNameSnapshot", "requestedArrivalAt",
        "requestProtocolVersion", "draftRevision", "estimatedTotalAmount", "totalAmountCents", "changeReason", "changeSummary", "submittedAt", "approvedAt", "createdByUserId"
      FROM "SpotProcurementVersion"
      WHERE "id" = ${procurement.currentVersionId} AND "procurementId" = ${procurement.id}
      LIMIT 1 FOR UPDATE
    `);
    if (!rows[0]) throw new ConflictException("零星采购当前版本不存在或归属不正确");
    return rows[0];
  }

  private async requireLockedApprovalInstance(tx: Prisma.TransactionClient, versionId: string, status: string) {
    const rows = await tx.$queryRaw<Array<ApprovalLockRow>>(Prisma.sql`
      SELECT "id", "status", "currentNodeIndex", "frozenNodes", "applicantUserId"
      FROM "ApprovalInstance"
      WHERE "businessType" = ${SPOT_PROCUREMENT_BUSINESS_TYPES.application}
        AND "businessId" = ${versionId}
        AND "flowType" = 'spot_procurement.approve'
        AND "status" = ${status}
      ORDER BY "updatedAt" DESC, "id" DESC
      FOR UPDATE
    `);
    if (rows.length !== 1) {
      throw new ConflictException("当前采购审批实例不存在、重复或状态已变化");
    }
    return rows[0];
  }

  private approveCurrentNode(frozenNodes: Prisma.JsonValue, currentNodeIndex: number, approvedRoleKey: RoleKey) {
    if (!Array.isArray(frozenNodes)) throw new ConflictException("采购审批节点快照损坏");
    const nodes = frozenNodes.map((node) => ({ ...(node as object) })) as SpotProcurementApprovalNode[];
    const current = nodes[currentNodeIndex];
    if (!current) throw new ConflictException("采购审批当前节点不存在");
    current.approvedRoleKeys = [...new Set([...(current.approvedRoleKeys ?? []), approvedRoleKey])];
    return nodes;
  }

  private async recordReviewAudit(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    versionId: string,
    procurementId: string,
    decision: string,
    approvedRoleKey: RoleKey,
    extraMetadata: Record<string, Prisma.InputJsonValue> = {}
  ) {
    await this.audit.record(tx, {
      actorUserId,
      action: `spot_procurement.approval.${decision}`,
      businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.application,
      businessId: versionId,
      metadata: { procurementId, reviewRoleKey: approvedRoleKey, ...extraMetadata }
    });
  }

  private applicationReadModel(procurement: Pick<ProcurementLockRow, "id" | "projectId" | "code" | "status">, version: Pick<VersionLockRow, "id" | "versionNo" | "status" | "draftRevision" | "requestProtocolVersion">) {
    return {
      procurementId: procurement.id,
      projectId: procurement.projectId,
      code: procurement.code,
      status: procurement.status,
      currentVersionId: version.id,
      versionId: version.id,
      versionNo: version.versionNo,
      versionStatus: version.status,
      ...(version.requestProtocolVersion === 2 ? {draftRevision: version.draftRevision, requestProtocolVersion: 2} : {}),
      totalAmountCents: null,
      amountStatus: "pending_payment_application"
    };
  }

  private async nextApplicationCode(tx: Prisma.TransactionClient) {
    const dateKey = shanghaiDateKey(new Date());
    const prefix = `LXCG-${dateKey}-`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`spot-procurement-code:${dateKey}`}))`;
    const existing = await tx.spotProcurement.findMany({
      where: { code: { startsWith: prefix } },
      select: { code: true }
    });
    const deletionAudits = await tx.auditLog.findMany({
      where: { action: "spot_procurement.draft.delete", metadata: { path: ["code"], string_starts_with: prefix } },
      select: { metadata: true }
    });
    const deletedCodes = deletionAudits.map(log => {
      const metadata = log.metadata;
      if (!metadata || typeof metadata !== "object" || Array.isArray(metadata) || typeof metadata.code !== "string") {
        throw new ConflictException("采购编号审计不完整，请联系管理员核对后重试");
      }
      return metadata.code;
    });
    // Keep the original daily advisory lock; removed drafts still own their numbers.
    const sequence =
      Math.max(
        0,
        ...[...existing.map(procurement => procurement.code), ...deletedCodes]
          .filter(code => code.startsWith(prefix))
          .map(code => applicationCodeSequence(code, prefix))
      ) + 1;
    return `${prefix}${String(sequence).padStart(3, "0")}`;
  }

  private async loadActorRoleKeys(tx: Prisma.TransactionClient, actorUserId: string, projectId: string): Promise<RoleKey[]> {
    const [globalPositions, projectPositions, memberPositions] = await Promise.all([
      tx.userPosition.findMany({ where: { userId: actorUserId, projectId: null }, select: { positionId: true } }),
      tx.userPosition.findMany({ where: { userId: actorUserId, projectId }, select: { positionId: true } }),
      tx.projectMember.findMany({ where: { userId: actorUserId, projectId }, select: { positionKey: true } })
    ]);
    const positionIds = [...new Set([...globalPositions, ...projectPositions].map((position) => position.positionId))];
    const positions = positionIds.length
      ? await tx.position.findMany({ where: { id: { in: positionIds } }, select: { id: true, key: true } })
      : [];
    const keyByPositionId = new Map(positions.map((position) => [position.id, position.key as RoleKey]));
    return resolveEffectiveRoleKeys(
      globalPositions.flatMap((position) => {
        const key = keyByPositionId.get(position.positionId);
        return key ? [key] : [];
      }),
      [
        ...projectPositions.flatMap((position) => {
          const key = keyByPositionId.get(position.positionId);
          return key ? [key] : [];
        }),
        ...memberPositions.map((position) => position.positionKey as RoleKey)
      ]
    );
  }

  private requireAnyRole(roles: readonly RoleKey[], allowed: ReadonlySet<RoleKey>, message: string) {
    if (!roles.some((role) => allowed.has(role))) throw new ForbiddenException(message);
  }

  private async runWrite<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      const code = prismaErrorCode(error);
      if (["P2002", "P2034", "P2003", "P2025"].includes(code ?? "")) {
        throw new ConflictException("采购数据已变化，请刷新后重试");
      }
      throw error;
    }
  }
}

function requiredText(value: unknown, message: string) {
  const normalized = typeof value === "string" ? collapseUnicodeWhitespace(value) : "";
  if (!normalized) throw new BadRequestException(message);
  return normalized;
}

function optionalText(value: unknown) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new BadRequestException("文字字段格式不正确");
  return trimUnicodeWhitespace(value) || null;
}

function shanghaiDateKey(value: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(value);
  const values = new Map(parts.map((part) => [part.type, part.value]));
  return `${values.get("year")}${values.get("month")}${values.get("day")}`;
}

function applicationCodeSequence(code: string, prefix: string) {
  const suffix = code.slice(prefix.length);
  return /^\d+$/u.test(suffix) ? Number(suffix) : 0;
}

function abnormalTerminationReadModel(termination: {
  id: string;
  procurementId: string;
  status: string;
  reason: string;
  requestedByUserId: string;
  requestedAt: Date;
  confirmedByUserId: string | null;
  confirmedAt: Date | null;
  rejectedByUserId?: string | null;
  rejectedAt?: Date | null;
  rejectionReason?: string | null;
}) {
  return {
    id: termination.id,
    procurementId: termination.procurementId,
    status: termination.status,
    reason: termination.reason,
    requestedByUserId: termination.requestedByUserId,
    requestedAt: termination.requestedAt.toISOString(),
    confirmedByUserId: termination.confirmedByUserId,
    confirmedAt: termination.confirmedAt?.toISOString() ?? null,
    ...(termination.rejectedByUserId !== undefined ? { rejectedByUserId: termination.rejectedByUserId } : {}),
    ...(termination.rejectedAt !== undefined ? { rejectedAt: termination.rejectedAt?.toISOString() ?? null } : {}),
    ...(termination.rejectionReason !== undefined ? { rejectionReason: termination.rejectionReason } : {})
  };
}

function prismaErrorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? error.code
    : null;
}
