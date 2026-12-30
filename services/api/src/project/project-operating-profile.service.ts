import { lockMasterDataRow } from "../master-data/master-data-lifecycle";
import { CompanyEntityAccess } from "../company-entity/company-entity-access";
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  ACTION_REQUIRED_ROLES,
  CONTRACT_LEDGER_READ_ROLE_KEYS,
  PROJECT_OPERATING_TAKEOVER_STATUSES,
  PROJECT_OPERATING_TAKEOVER_STATUS_LABELS,
  type ProjectContractingMode,
  type ProjectOperatingTakeoverStatus
} from "@jiangkong/shared-domain";
import { AuditService } from "../audit/audit.service";
import { PROJECT_OVERVIEW_READ_POSITION_KEYS } from "../auth/ledger-read-positions";
import { PrismaService } from "../database/prisma.service";
import { translateOperatingProfileConstraint } from "./project-operating-constraint";
import { autoActivateProjectOperatingLedgerIfReadyInTransaction } from "./project-operating-activation";
import { PARTICIPANT_DEACTIVATION_DEFINITION, freezeParticipantDeactivation, validateParticipantDeactivation } from "./project-base-entry";

export interface UpdateProjectOperatingProfileInput {
  operatingLedgerEffectiveDate?: string | null;
  takeoverCompletedDate?: string | null;
  takeoverStatus?: string;
}

export interface AddProjectParticipatingCompanyInput {
  companyEntityId: string;
  effectiveFrom: string;
  changeReason: string;
}

export interface DeactivateProjectParticipatingCompanyInput {
  endedOn: string;
  changeReason: string;
  definitionVersion?: number;
}

const PROFILE_SELECT = {
  id: true,
  operatingLedgerEffectiveDate: true,
  takeoverCompletedDate: true,
  takeoverStatus: true
} as const;

/**
 * 项目经营接管状态合法流转表：
 * - preparing -> operating_with_takeover / balance_review / takeover_completed（新项目可直接完成）
 * - operating_with_takeover -> balance_review / takeover_completed
 * - balance_review -> takeover_completed
 * - takeover_completed <-> supplemental_review（按 2026-08-12 规格 24.1：后续发现遗漏且影响原结论时转为需要补充复核，复核完成后回到经营接管完成）
 * - 任意状态均允许保持原状态不变，禁止向更早阶段回退
 */
const ALLOWED_TAKEOVER_STATUS_TRANSITIONS: Readonly<
  Record<ProjectOperatingTakeoverStatus, readonly ProjectOperatingTakeoverStatus[]>
> = Object.freeze({
  preparing: ["preparing", "operating_with_takeover", "balance_review", "takeover_completed"],
  operating_with_takeover: ["operating_with_takeover", "balance_review", "takeover_completed"],
  balance_review: ["balance_review", "takeover_completed"],
  takeover_completed: ["takeover_completed", "supplemental_review"],
  supplemental_review: ["supplemental_review", "takeover_completed"]
});

@Injectable()
export class ProjectOperatingProfileService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    private readonly audit: AuditService = new AuditService(),
    @Optional()
    private readonly masterDataAccess: CompanyEntityAccess = new CompanyEntityAccess(prisma)
  ) {}

  async assertCanMaintainBusinessEntry(
    projectId: string,
    actorUserId: string,
    tx: Prisma.TransactionClient = this.prisma
  ) {
    await this.masterDataAccess.assertCanMaintain(actorUserId, tx);
    const project = await tx.project.findUnique({ where: { id: projectId, isActive: true }, select: { id: true } });
    if (!project) throw new NotFoundException("项目不存在或已停用，请刷新后重试");
  }

  async assertCanMaintainOperatingProfileEntry(
    projectId: string,
    actorUserId: string,
    tx: Prisma.TransactionClient = this.prisma
  ) {
    await this.assertProjectFinanceManager(tx, actorUserId, projectId);
    const project = await tx.project.findUnique({ where: { id: projectId, isActive: true }, select: { id: true } });
    if (!project) throw new NotFoundException("项目不存在或已停用，请刷新后重试");
  }

  async assertCanDeactivateBusinessEntry(projectId: string, participantId: string, actorUserId: string,
    tx: Prisma.TransactionClient = this.prisma) {
    await this.assertCanMaintainBusinessEntry(projectId, actorUserId, tx);
    const participant = await tx.projectParticipatingCompany.findFirst({ where: { id: participantId, projectId }, select: { id: true } });
    if (!participant) throw new NotFoundException("项目参与公司不存在，请刷新后重试");
  }

  async listParticipatingCompanyOptions(projectId: string, actorUserId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: actorUserId },
      select: { id: true, isActive: true }
    });
    if (!user?.isActive) {
      throw new ForbiddenException("当前账号已停用或不存在，无权查看项目参与公司选项");
    }
    const allowed = await this.hasParticipatingCompanyOptionsReadRole(actorUserId, projectId);
    if (!allowed) {
      throw new ForbiddenException("当前账号缺少查看该项目参与公司选项的岗位权限");
    }
    const project = await this.prisma.project.findUnique({
      where: { id: projectId, isActive: true },
      select: { id: true }
    });
    if (!project) throw new NotFoundException("项目不存在或已停用，请刷新后重试");
    return this.prisma.companyEntity.findMany({
      where: { isActive: true, dataStatus: "complete" },
      select: { id: true, name: true, unifiedSocialCreditCode: true },
      orderBy: [{ name: "asc" }, { id: "asc" }]
    });
  }

  async listConstructionEnterpriseOptions(projectId: string, actorUserId: string) {
    await this.assertCanMaintainBusinessEntry(projectId, actorUserId);
    const activeParties = await this.prisma.businessParty.findMany({
      where: { status: "active" },
      select: { id: true }
    });
    const versions = await this.prisma.businessPartyVersion.findMany({
      where: { businessPartyId: { in: activeParties.map((party) => party.id) } },
      select: { id: true, versionNo: true, snapshot: true },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }]
    });
    return versions.flatMap((version) => {
      const snapshot = version.snapshot as Record<string, unknown>;
      const name = typeof snapshot.name === "string" ? snapshot.name.trim() : "";
      if (!name) return [];
      return [{
        id: version.id,
        versionNo: version.versionNo,
        name,
        creditCode: typeof snapshot.unifiedSocialCreditCode === "string"
          ? snapshot.unifiedSocialCreditCode
          : null
      }];
    });
  }

  async getProfile(projectId: string, actorUserId: string) {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId, isActive: true },
      select: {
        ...PROFILE_SELECT,
        constructionEnterpriseLockedAt: true,
        contractingMode: true,
        generalContractorCompanyEntityId: true,
        generalContractorCompanyEntityVersionId: true
      }
    });
    if (!project) {
      throw new NotFoundException("项目不存在或已停用，请刷新后重试");
    }
    const isSelfOperated = project.contractingMode === "self_operated";
    const [constructionEnterprise, selfOperatedAnchor, participatingCompanies] = await Promise.all([
      isSelfOperated
        ? Promise.resolve(null)
        : this.prisma.projectAffiliateAssignment.findFirst({
            where: { projectId, endedAt: null, assignmentKind: "external_affiliate" },
            orderBy: { effectiveFrom: "desc" },
            select: {
              id: true,
              businessPartyId: true,
              businessPartyVersionId: true,
              affiliateNameSnapshot: true,
              affiliateCreditCodeSnapshot: true,
              effectiveFrom: true
            }
          }),
      isSelfOperated
        ? this.prisma.projectAffiliateAssignment.findFirst({
            where: { projectId, endedAt: null, assignmentKind: "self_operated_anchor" },
            orderBy: { effectiveFrom: "desc" },
            select: {
              sourceCompanyEntityId: true,
              sourceCompanyEntityVersionId: true,
              affiliateNameSnapshot: true,
              affiliateCreditCodeSnapshot: true,
              effectiveFrom: true
            }
          })
        : Promise.resolve(null),
      this.prisma.projectParticipatingCompany.findMany({
        where: { projectId },
        orderBy: [{ endedAt: "asc" }, { effectiveFrom: "desc" }]
      })
    ]);
    const contractingMode: ProjectContractingMode =
      project.contractingMode === "self_operated" ||
      project.contractingMode === "external_construction_enterprise" ||
      project.contractingMode === "unconfigured"
        ? project.contractingMode
        : constructionEnterprise
          ? "external_construction_enterprise"
          : "unconfigured";

    let generalContractorCompany: {
      companyEntityId: string;
      companyEntityVersionId: string;
      name: string;
      creditCode: string | null;
      effectiveFrom: string;
      lockedAt: string | null;
      isLocked: boolean;
    } | null = null;
    if (contractingMode === "self_operated") {
      if (selfOperatedAnchor) {
        generalContractorCompany = {
          companyEntityId:
            project.generalContractorCompanyEntityId ??
            selfOperatedAnchor.sourceCompanyEntityId ??
            "",
          companyEntityVersionId:
            project.generalContractorCompanyEntityVersionId ??
            selfOperatedAnchor.sourceCompanyEntityVersionId ??
            "",
          name: selfOperatedAnchor.affiliateNameSnapshot,
          creditCode: selfOperatedAnchor.affiliateCreditCodeSnapshot,
          effectiveFrom: dateOnly(selfOperatedAnchor.effectiveFrom),
          lockedAt: project.constructionEnterpriseLockedAt?.toISOString() ?? null,
          isLocked: true
        };
      } else if (
        project.generalContractorCompanyEntityId &&
        project.generalContractorCompanyEntityVersionId
      ) {
        const companyVersion = await this.prisma.companyEntityVersion.findUnique({
          where: { id: project.generalContractorCompanyEntityVersionId },
          select: { name: true, unifiedSocialCreditCode: true }
        });
        if (companyVersion) {
          const fallbackDate =
            project.operatingLedgerEffectiveDate ??
            project.constructionEnterpriseLockedAt ??
            new Date();
          generalContractorCompany = {
            companyEntityId: project.generalContractorCompanyEntityId,
            companyEntityVersionId: project.generalContractorCompanyEntityVersionId,
            name: companyVersion.name,
            creditCode: companyVersion.unifiedSocialCreditCode ?? null,
            effectiveFrom: dateOnly(fallbackDate),
            lockedAt: project.constructionEnterpriseLockedAt?.toISOString() ?? null,
            isLocked: true
          };
        }
      }
    }

    const canManage = await this.isProjectFinanceManager(actorUserId, projectId);
    const hasOverviewAccess = canManage || await this.hasOverviewReadRole(actorUserId, projectId);
    const canManageMasterData = hasOverviewAccess ? await this.masterDataAccess.canMaintain(actorUserId) : false;
    const entrySnapshots = hasOverviewAccess
      ? await this.prisma.businessEntrySubmissionSnapshot.findMany({
          where: { projectId, sceneKey: { in: ["project_create", PARTICIPANT_DEACTIVATION_DEFINITION.key] } },
          select: { sceneKey: true, entityId: true, revision: true, definitionVersion: true,
            valuesSnapshot: true, frozenAt: true },
          orderBy: { frozenAt: "asc" }
        })
      : [];
    return {
      ...toProfileReadModel(project),
      contractingMode,
      canManage,
      canManageMasterData,
      deactivationDefinition: canManageMasterData ? PARTICIPANT_DEACTIVATION_DEFINITION : null,
      entrySnapshots: entrySnapshots.map((snapshot) => {
        const source = snapshot.valuesSnapshot && typeof snapshot.valuesSnapshot === "object" && !Array.isArray(snapshot.valuesSnapshot)
          ? snapshot.valuesSnapshot as Record<string, unknown> : {};
        const creation = snapshot.sceneKey === "project_create";
        const allowedFields = creation ? ["code", "name"] : ["endedOn", "changeReason"];
        return {
          sceneLabel: creation ? "新建项目" : "停止新增业务",
          revision: snapshot.revision, definitionVersion: snapshot.definitionVersion, frozenAt: snapshot.frozenAt,
          ...(!creation ? { companyName: participatingCompanies.find((participant) => participant.id === snapshot.entityId)?.companyNameSnapshot ?? "历史参与公司" } : {}),
          values: Object.fromEntries(allowedFields.filter((key) => typeof source[key] === "string").map((key) => [key, source[key]]))
        };
      }),
      constructionEnterprise:
        contractingMode === "external_construction_enterprise" && constructionEnterprise
          ? {
              assignmentId: constructionEnterprise.id,
              businessPartyId: constructionEnterprise.businessPartyId,
              businessPartyVersionId: constructionEnterprise.businessPartyVersionId,
              name: constructionEnterprise.affiliateNameSnapshot,
              creditCode: constructionEnterprise.affiliateCreditCodeSnapshot,
              effectiveFrom: dateOnly(constructionEnterprise.effectiveFrom),
              lockedAt: project.constructionEnterpriseLockedAt?.toISOString() ?? null,
              isLocked: true
            }
          : null,
      generalContractorCompany,
      participatingCompanies: participatingCompanies.map((participant) => {
        const model = toParticipatingCompanyReadModel(participant);
        return hasOverviewAccess ? model : { ...model, changeReason: "" };
      })
    };
  }

  async updateProfile(
    projectId: string,
    actorUserId: string,
    input: UpdateProjectOperatingProfileInput
  ) {
    return translateOperatingProfileConstraint(
      this.prisma.$transaction((tx) =>
        this.updateProfileInTransaction(tx, projectId, actorUserId, input)
      ),
      { mapSerializationConflict: true }
    );
  }

  async updateProfileInTransaction(
    tx: Prisma.TransactionClient,
    projectId: string,
    actorUserId: string,
    input: UpdateProjectOperatingProfileInput
  ) {
    return translateOperatingProfileConstraint(
      this.updateProfileInTransactionRaw(tx, projectId, actorUserId, input),
      { mapSerializationConflict: true }
    );
  }

  private async updateProfileInTransactionRaw(
    tx: Prisma.TransactionClient,
    projectId: string,
    actorUserId: string,
    input: UpdateProjectOperatingProfileInput
  ) {
    await this.assertProjectFinanceManager(tx, actorUserId, projectId);
    if (typeof (tx as { $queryRaw?: unknown }).$queryRaw === "function") {
      await lockMasterDataRow(tx, "Project", projectId);
    }
    const current = await tx.project.findUnique({
      where: { id: projectId, isActive: true },
      select: PROFILE_SELECT
    });
    if (!current) {
      throw new NotFoundException("项目不存在或已停用，请刷新后重试");
    }

    const data: Prisma.ProjectUpdateInput = {};
    if (input.operatingLedgerEffectiveDate !== undefined) {
      data.operatingLedgerEffectiveDate = optionalDateOnly(
        input.operatingLedgerEffectiveDate,
        "经营账生效日"
      );
    }
    let nextTakeoverCompletedDate = current.takeoverCompletedDate;
    if (input.takeoverCompletedDate !== undefined) {
      nextTakeoverCompletedDate = optionalDateOnly(
        input.takeoverCompletedDate,
        "经营接管完成日"
      );
      data.takeoverCompletedDate = nextTakeoverCompletedDate;
    }
    const currentStatus = current.takeoverStatus as ProjectOperatingTakeoverStatus;
    let nextStatus = currentStatus;
    if (input.takeoverStatus !== undefined) {
      if (
        !PROJECT_OPERATING_TAKEOVER_STATUSES.includes(
          input.takeoverStatus as ProjectOperatingTakeoverStatus
        )
      ) {
        throw new BadRequestException("经营接管状态不受支持，请重新选择");
      }
      nextStatus = input.takeoverStatus as ProjectOperatingTakeoverStatus;
      const allowedTargets = ALLOWED_TAKEOVER_STATUS_TRANSITIONS[currentStatus];
      if (!allowedTargets || !allowedTargets.includes(nextStatus)) {
        const fromLabel =
          PROJECT_OPERATING_TAKEOVER_STATUS_LABELS[currentStatus] ?? current.takeoverStatus;
        const toLabel = PROJECT_OPERATING_TAKEOVER_STATUS_LABELS[nextStatus];
        throw new BadRequestException(
          `经营接管状态不能从“${fromLabel}”变更为“${toLabel}”，请按接管流程顺序推进`
        );
      }
      data.takeoverStatus = nextStatus;
    }
    if (!Object.keys(data).length) {
      throw new BadRequestException("请至少填写一项项目经营档案变更");
    }
    if (
      (currentStatus === "takeover_completed" || currentStatus === "supplemental_review") &&
      current.takeoverCompletedDate !== null &&
      input.takeoverCompletedDate === null
    ) {
      throw new BadRequestException("经营接管完成后不能清空经营接管完成日");
    }
    if (nextStatus === "takeover_completed" && nextTakeoverCompletedDate === null) {
      throw new BadRequestException("接管完成时必须填写经营接管完成日");
    }

    const updated = await tx.project.update({
      where: { id: projectId },
      data,
      select: PROFILE_SELECT
    });
    await this.audit.record(tx, {
      actorUserId,
      action: "project.operating_profile.update",
      businessType: "project",
      businessId: projectId,
      metadata: {
        operatingLedgerEffectiveDate:
          updated.operatingLedgerEffectiveDate?.toISOString().slice(0, 10) ?? null,
        takeoverCompletedDate:
          updated.takeoverCompletedDate?.toISOString().slice(0, 10) ?? null,
        takeoverStatus: updated.takeoverStatus
      }
    });
    return toProfileReadModel(updated);
  }

  async addParticipatingCompany(
    projectId: string,
    actorUserId: string,
    input: AddProjectParticipatingCompanyInput
  ) {
    const companyEntityId = requiredText(input.companyEntityId, "请选择我方参与公司");
    const effectiveFrom = requiredDateOnly(input.effectiveFrom, "参与公司生效日");
    const changeReason = requiredText(input.changeReason, "请填写参与公司加入原因");

    return translateOperatingProfileConstraint(this.prisma.$transaction(async (tx) => {
      await this.masterDataAccess.assertCanMaintain(actorUserId, tx);
      await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "Project" WHERE "id" = ${projectId} FOR UPDATE
      `);
      const project = await tx.project.findUnique({
        where: { id: projectId, isActive: true },
        select: { id: true, isActive: true }
      });
      if (!project) {
        throw new NotFoundException("项目不存在或已停用，请刷新后重试");
      }

      await lockMasterDataRow(tx, "CompanyEntity", companyEntityId);
      const company = await tx.companyEntity.findUnique({
        where: { id: companyEntityId },
        select: {
          id: true,
          name: true,
          unifiedSocialCreditCode: true,
          currentVersionNo: true,
          isActive: true,
          dataStatus: true
        }
      });
      if (!company?.isActive || company.dataStatus !== "complete") {
        throw new BadRequestException("所选我方公司不存在、资料不完整或已停用，不能加入项目");
      }
      const companyVersion = await tx.companyEntityVersion.findUnique({
        where: {
          companyEntityId_versionNo: {
            companyEntityId,
            versionNo: company.currentVersionNo
          }
        },
        select: {
          id: true,
          companyEntityId: true,
          versionNo: true,
          name: true,
          unifiedSocialCreditCode: true,
          isActive: true
        }
      });
      if (!companyVersion?.isActive) {
        throw new BadRequestException("所选我方公司缺少有效版本，请先维护公司资料");
      }

      const current = await tx.projectParticipatingCompany.findFirst({
        where: {
          projectId,
          companyEntityId,
          OR: [{ endedAt: null }, { endedAt: { gt: effectiveFrom } }]
        },
        select: { id: true }
      });
      if (current) {
        throw new BadRequestException("该公司已在本项目参与公司名单中");
      }

      const participant = await tx.projectParticipatingCompany.create({
        data: {
          projectId,
          companyEntityId,
          companyEntityVersionId: companyVersion.id,
          companyNameSnapshot: companyVersion.name,
          companyCreditCodeSnapshot: companyVersion.unifiedSocialCreditCode,
          effectiveFrom,
          changeReason,
          addedByUserId: actorUserId
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "project.participating_company.add",
        businessType: "project_participating_company",
        businessId: participant.id,
        metadata: { projectId, companyEntityId, effectiveFrom: input.effectiveFrom, changeReason }
      });
      await autoActivateProjectOperatingLedgerIfReadyInTransaction(tx, {
        projectId,
        actorUserId,
        audit: this.audit,
        triggerSource: "participating_company"
      });
      return toParticipatingCompanyReadModel(participant);
    }));
  }

  async removeParticipatingCompany(
    projectId: string,
    participantId: string,
    actorUserId: string
  ) {
    return translateOperatingProfileConstraint(this.prisma.$transaction(async (tx) => {
      await this.masterDataAccess.assertCanMaintain(actorUserId, tx);
      const [participant] = await tx.$queryRaw<
        Array<{
          id: string;
          projectId: string;
          companyEntityId: string;
          companyEntityVersionId: string;
          effectiveFrom: Date;
          endedAt: Date | null;
          generalContractorCompanyEntityId?: string | null;
        }>
      >(Prisma.sql`
        SELECT ppc."id", ppc."projectId", ppc."companyEntityId", ppc."companyEntityVersionId",
               ppc."effectiveFrom", ppc."endedAt", p."generalContractorCompanyEntityId"
        FROM "ProjectParticipatingCompany" ppc
        INNER JOIN "Project" p ON p."id" = ppc."projectId"
        WHERE ppc."id" = ${participantId} AND ppc."projectId" = ${projectId}
        FOR UPDATE OF ppc
      `);
      if (!participant) {
        throw new NotFoundException("项目参与公司不存在，请刷新后重试");
      }
      if (
        participant.generalContractorCompanyEntityId &&
        participant.companyEntityId === participant.generalContractorCompanyEntityId
      ) {
        throw new BadRequestException("自营总包公司不可移出或停用项目参与公司名单");
      }

      const [formalFactResult] = await tx.$queryRaw<Array<{
        hasFormalFacts: boolean;
        breaksLedgerCoverage: boolean;
      }>>(
        Prisma.sql`
          SELECT (
            EXISTS (
              SELECT 1
              FROM "Contract" contract
              INNER JOIN "ContractVersion" version ON version."contractId" = contract."id"
              WHERE contract."projectId" = ${projectId}
                AND version."status" = 'effective'
                AND (
                  contract."companyEntityId" = ${participant.companyEntityId}
                  OR version."companyEntityIdSnapshot" = ${participant.companyEntityId}
                )
            )
            OR EXISTS (
              SELECT 1
              FROM "ProjectAffiliateCompanyContract" company_contract
              WHERE company_contract."projectId" = ${projectId}
                AND company_contract."companyEntityId" = ${participant.companyEntityId}
                AND company_contract."status" = 'confirmed'
            )
            OR EXISTS (
              SELECT 1
              FROM "ExpenseClaim" claim
              WHERE claim."projectId" = ${projectId}
                AND claim."voidedAt" IS NULL
                AND claim."status" IN (
                  'approved_pending_payment', 'partially_paid', 'paid',
                  'approved_pending_disbursement', 'partially_disbursed', 'disbursed',
                  'offset_completed'
                )
                AND (
                  claim."companyEntityId" = ${participant.companyEntityId}
                  OR claim."paymentSubjectCompanyEntityId" = ${participant.companyEntityId}
                )
            )
            OR EXISTS (
              SELECT 1
              FROM "PaymentExecution" execution
              INNER JOIN "PaymentExecutionAllocation" allocation
                ON allocation."paymentExecutionId" = execution."id"
              WHERE allocation."projectId" = ${projectId}
                AND execution."companyEntityIdSnapshot" = ${participant.companyEntityId}
            )
            OR EXISTS (
              SELECT 1
              FROM "SpotProcurementPayment" payment
              WHERE payment."projectId" = ${projectId}
                AND payment."invalidatedAt" IS NULL
                AND payment."status" IN ('approved_pending_payment', 'partially_paid', 'paid')
                AND payment."payerCompanyEntityId" = ${participant.companyEntityId}
            )
            OR EXISTS (
              SELECT 1
              FROM "ProjectUpstreamFundFact" upstream_fact
              WHERE upstream_fact."projectId" = ${projectId}
                AND upstream_fact."companyEntityId" = ${participant.companyEntityId}
                AND upstream_fact."status" = 'confirmed'
            )
            OR "hasProjectParticipatingCompanyOperatingReferences"(
              ${projectId},
              ${participant.companyEntityId},
              ${participant.companyEntityVersionId}
            )
          ) AS "hasFormalFacts",
          NOT "hasProjectParticipatingCompanyCoverage"(
            ${projectId},
            ${participantId}
          ) AS "breaksLedgerCoverage"
        `
      );
      if (formalFactResult?.hasFormalFacts) {
        throw new BadRequestException(
          "该公司已有正式经营事实，只能停止新增业务，不能删除"
        );
      }
      if (formalFactResult?.breaksLedgerCoverage) {
        throw new BadRequestException("启用经营账前必须至少设置一家我方参与公司");
      }

      await tx.projectParticipatingCompany.delete({ where: { id: participant.id } });
      await this.audit.record(tx, {
        actorUserId,
        action: "project.participating_company.remove",
        businessType: "project_participating_company",
        businessId: participant.id,
        metadata: { projectId, companyEntityId: participant.companyEntityId }
      });
      return { removed: true, participantId: participant.id };
    }), { mapSerializationConflict: true });
  }

  async validateParticipatingCompanyDeactivation(projectId: string, participantId: string, actorUserId: string,
    input: DeactivateProjectParticipatingCompanyInput) {
    await this.masterDataAccess.assertCanMaintain(actorUserId);
    const participant = await this.prisma.projectParticipatingCompany.findFirst({ where: { id: participantId, projectId } });
    if (!participant) throw new NotFoundException("项目参与公司不存在，请刷新后重试");
    if (typeof this.prisma.project?.findUnique === "function") {
      const project = await this.prisma.project.findUnique({
        where: { id: projectId },
        select: { generalContractorCompanyEntityId: true }
      });
      if (
        project?.generalContractorCompanyEntityId &&
        participant.companyEntityId === project.generalContractorCompanyEntityId
      ) {
        throw new BadRequestException("自营总包公司不可移出或停用项目参与公司名单");
      }
    }
    if (participant.endedAt) throw new BadRequestException("该公司已经停止新增业务，请刷新后重试");
    const endedAt = requiredDateOnly(input.endedOn, "停止新增业务日期");
    const changeReason = requiredText(input.changeReason, "请填写停止新增业务原因");
    if (endedAt.getTime() < participant.effectiveFrom.getTime()) throw new BadRequestException("停止新增业务日期不能早于参与公司生效日");
    return validateParticipantDeactivation(participant.id, { endedOn: dateOnly(endedAt), changeReason }, input.definitionVersion);
  }

  async deactivateParticipatingCompany(
    projectId: string,
    participantId: string,
    actorUserId: string,
    input: DeactivateProjectParticipatingCompanyInput
  ) {
    const endedAt = requiredDateOnly(input.endedOn, "停止新增业务日期");
    const changeReason = requiredText(input.changeReason, "请填写停止新增业务原因");

    return translateOperatingProfileConstraint(this.prisma.$transaction(async (tx) => {
      await this.masterDataAccess.assertCanMaintain(actorUserId, tx);
      const [lockedProject] = await tx.$queryRaw<
        Array<{
          id: string;
          contractingMode?: string | null;
          generalContractorCompanyEntityId?: string | null;
        }>
      >(Prisma.sql`
        SELECT "id", "contractingMode", "generalContractorCompanyEntityId"
        FROM "Project" WHERE "id" = ${projectId} FOR UPDATE
      `);
      const [participant] = await tx.$queryRaw<
        Array<{
          id: string;
          projectId: string;
          companyEntityId: string;
          companyEntityVersionId: string;
          effectiveFrom: Date;
          endedAt: Date | null;
        }>
      >(Prisma.sql`
        SELECT "id", "projectId", "companyEntityId", "companyEntityVersionId", "effectiveFrom", "endedAt"
        FROM "ProjectParticipatingCompany"
        WHERE "id" = ${participantId} AND "projectId" = ${projectId}
        FOR UPDATE
      `);
      if (!participant) {
        throw new NotFoundException("项目参与公司不存在，请刷新后重试");
      }
      if (
        lockedProject?.generalContractorCompanyEntityId &&
        participant.companyEntityId === lockedProject.generalContractorCompanyEntityId
      ) {
        throw new BadRequestException("自营总包公司不可移出或停用项目参与公司名单");
      }
      if (participant.endedAt) {
        throw new BadRequestException("该公司已经停止新增业务，请刷新后重试");
      }
      if (endedAt.getTime() < participant.effectiveFrom.getTime()) {
        throw new BadRequestException("停止新增业务日期不能早于参与公司生效日");
      }

      const [ledgerCoverage] = await tx.$queryRaw<Array<{ breaksLedgerCoverage: boolean }>>(
        Prisma.sql`
          SELECT NOT "hasProjectParticipatingCompanyCoverage"(
            ${projectId},
            ${participant.id},
            ${participant.effectiveFrom}::date,
            ${endedAt}::date
          ) AS "breaksLedgerCoverage"
        `
      );
      if (ledgerCoverage?.breaksLedgerCoverage) {
        throw new BadRequestException("启用经营账前必须至少设置一家我方参与公司");
      }

      const [laterFact] = await tx.$queryRaw<Array<{ occurredAt: Date }>>(Prisma.sql`
        SELECT fact."occurredAt" FROM (
          SELECT COALESCE(version."effectiveAt", version."createdAt") AS "occurredAt"
            FROM "ContractVersion" version INNER JOIN "Contract" contract ON contract."id" = version."contractId"
            WHERE contract."projectId" = ${projectId} AND version."status" = 'effective'
              AND (contract."companyEntityId" = ${participant.companyEntityId} OR version."companyEntityIdSnapshot" = ${participant.companyEntityId})
          UNION ALL SELECT fact."signedAt" FROM "ProjectAffiliateCompanyContract" fact
            WHERE fact."projectId" = ${projectId} AND fact."companyEntityId" = ${participant.companyEntityId} AND fact."status" = 'confirmed'
          UNION ALL SELECT COALESCE(claim."approvedAt", claim."createdAt") FROM "ExpenseClaim" claim
            WHERE claim."projectId" = ${projectId} AND claim."voidedAt" IS NULL
              AND claim."status" IN ('approved_pending_payment','partially_paid','paid','approved_pending_disbursement','partially_disbursed','disbursed','offset_completed')
              AND (claim."companyEntityId" = ${participant.companyEntityId} OR claim."paymentSubjectCompanyEntityId" = ${participant.companyEntityId})
          UNION ALL SELECT execution."paidAt" FROM "PaymentExecutionAllocation" allocation
            INNER JOIN "PaymentExecution" execution ON execution."id" = allocation."paymentExecutionId"
            WHERE allocation."projectId" = ${projectId} AND execution."companyEntityIdSnapshot" = ${participant.companyEntityId}
          UNION ALL SELECT COALESCE(payment."approvedAt", payment."createdAt") FROM "SpotProcurementPayment" payment
            WHERE payment."projectId" = ${projectId} AND payment."payerCompanyEntityId" = ${participant.companyEntityId}
              AND payment."invalidatedAt" IS NULL AND payment."status" IN ('approved_pending_payment','partially_paid','paid')
          UNION ALL SELECT ${endedAt}::timestamp
            WHERE "hasProjectParticipatingCompanyOperatingReferences"(
              ${projectId},
              ${participant.companyEntityId},
              ${participant.companyEntityVersionId},
              ${endedAt}::timestamp
            )
        ) fact
        WHERE fact."occurredAt" >= ${endedAt}::timestamp
        LIMIT 1
      `);
      if (laterFact) {
        throw new BadRequestException("停止日期当日或之后已有正式经营事实，不能截断参与期间");
      }

      const updated = await tx.projectParticipatingCompany.update({
        where: { id: participant.id },
        data: { endedAt, endedByUserId: actorUserId, changeReason }
      });
      const entrySnapshot = await freezeParticipantDeactivation(tx, this.audit, actorUserId, participant,
        { endedOn: dateOnly(endedAt), changeReason }, input.definitionVersion);
      await this.audit.record(tx, {
        actorUserId,
        action: "project.participating_company.deactivate",
        businessType: "project_participating_company",
        businessId: participant.id,
        metadata: {
          projectId,
          companyEntityId: participant.companyEntityId,
          endedOn: input.endedOn,
          changeReason
        }
      });
      return { ...toParticipatingCompanyReadModel(updated), entrySnapshot };
    }), { mapSerializationConflict: true });
  }

  private async assertProjectFinanceManager(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    projectId: string
  ) {
    const allowed = await this.isProjectFinanceManager(actorUserId, projectId, tx);
    if (!allowed) {
      throw new ForbiddenException("只有财务主管可以维护项目经营档案");
    }
  }

  private async isProjectFinanceManager(
    actorUserId: string,
    projectId: string,
    client: Prisma.TransactionClient | PrismaService = this.prisma
  ) {
    const actor = await client.user.findUnique({
      where: { id: actorUserId },
      select: { id: true, isActive: true }
    });
    if (!actor?.isActive) {
      throw new ForbiddenException("当前账号不存在或已停用");
    }

    const [scopedPositions, projectMembers] = await Promise.all([
      client.userPosition.findMany({
        where: { userId: actorUserId, OR: [{ projectId: null }, { projectId }] },
        select: { positionId: true }
      }),
      client.projectMember.findMany({
        where: { userId: actorUserId, projectId },
        select: { positionKey: true }
      })
    ]);
    const positionIds = [...new Set(scopedPositions.map((row) => row.positionId))];
    const positions = positionIds.length
      ? await client.position.findMany({
          where: { id: { in: positionIds } },
          select: { key: true }
        })
      : [];
    return [...projectMembers.map((row) => row.positionKey), ...positions.map((row) => row.key)]
      .some((key) => key === "finance_director");
  }

  private async hasOverviewReadRole(
    actorUserId: string,
    projectId: string,
    client: Prisma.TransactionClient | PrismaService = this.prisma
  ) {
    const allowed = new Set<string>(PROJECT_OVERVIEW_READ_POSITION_KEYS);
    const [scopedPositions, projectMembers] = await Promise.all([
      client.userPosition.findMany({
        where: { userId: actorUserId, OR: [{ projectId: null }, { projectId }] },
        select: { positionId: true }
      }),
      client.projectMember.findMany({
        where: { userId: actorUserId, projectId },
        select: { positionKey: true }
      })
    ]);
    if (projectMembers.some((row) => allowed.has(row.positionKey))) {
      return true;
    }
    const positionIds = [...new Set(scopedPositions.map((row) => row.positionId))];
    if (!positionIds.length) return false;
    const positions = await client.position.findMany({
      where: { id: { in: positionIds } },
      select: { key: true }
    });
    return positions.some((row) => allowed.has(row.key));
  }

  private async hasParticipatingCompanyOptionsReadRole(
    actorUserId: string,
    projectId: string,
    client: Prisma.TransactionClient | PrismaService = this.prisma
  ) {
    const allowed = new Set<string>([
      ...ACTION_REQUIRED_ROLES["fund_flow.read"],
      ...CONTRACT_LEDGER_READ_ROLE_KEYS
    ]);
    const [scopedPositions, projectMembers] = await Promise.all([
      client.userPosition.findMany({
        where: { userId: actorUserId, OR: [{ projectId: null }, { projectId }] },
        select: { positionId: true }
      }),
      client.projectMember.findMany({
        where: { userId: actorUserId, projectId },
        select: { positionKey: true }
      })
    ]);
    if (projectMembers.some((row) => allowed.has(row.positionKey))) {
      return true;
    }
    const positionIds = [...new Set(scopedPositions.map((row) => row.positionId))];
    if (!positionIds.length) return false;
    const positions = await client.position.findMany({
      where: { id: { in: positionIds } },
      select: { key: true }
    });
    return positions.some((row) => allowed.has(row.key));
  }
}

function optionalDateOnly(value: string | null, label: string): Date | null {
  if (value === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new BadRequestException(`${label}格式不正确，请重新选择`);
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new BadRequestException(`${label}格式不正确，请重新选择`);
  }
  return date;
}

function requiredDateOnly(value: string, label: string): Date {
  return optionalDateOnly(requiredText(value, `请选择${label}`), label) as Date;
}

function requiredText(value: unknown, message: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new BadRequestException(message);
  }
  return value.trim();
}

function toProfileReadModel(profile: {
  id: string;
  operatingLedgerEffectiveDate: Date | null;
  takeoverCompletedDate: Date | null;
  takeoverStatus: string;
}) {
  return {
    projectId: profile.id,
    operatingLedgerEffectiveDate:
      profile.operatingLedgerEffectiveDate?.toISOString().slice(0, 10) ?? null,
    takeoverCompletedDate:
      profile.takeoverCompletedDate?.toISOString().slice(0, 10) ?? null,
    takeoverStatus: profile.takeoverStatus
  };
}

function toParticipatingCompanyReadModel(participant: {
  id: string;
  companyEntityId: string;
  companyNameSnapshot: string;
  companyCreditCodeSnapshot: string | null;
  effectiveFrom: Date;
  endedAt: Date | null;
  changeReason: string;
}) {
  const today = businessDateOnly();
  const effectiveFrom = dateOnly(participant.effectiveFrom);
  const endedAt = participant.endedAt ? dateOnly(participant.endedAt) : null;
  return {
    id: participant.id,
    companyEntityId: participant.companyEntityId,
    companyName: participant.companyNameSnapshot,
    companyCreditCode: participant.companyCreditCodeSnapshot,
    effectiveFrom,
    endedAt,
    changeReason: participant.changeReason,
    status: effectiveFrom > today
      ? "scheduled_active"
      : !endedAt
        ? "active"
        : endedAt <= today
          ? "inactive"
          : "scheduled_inactive"
  };
}

function dateOnly(value: Date) {
  return value.toISOString().slice(0, 10);
}

function businessDateOnly(now = new Date()) {
  const values = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(now).map((part) => [part.type, part.value])
  );
  return `${values.year}-${values.month}-${values.day}`;
}
