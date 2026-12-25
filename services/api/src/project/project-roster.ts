import { lockMasterDataRow } from "../master-data/master-data-lifecycle";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { type RoleKey } from "@jiangkong/shared-domain";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import type { AdjustProjectConstructionEnterpriseEffectiveDateDto } from "./dto/adjust-project-construction-enterprise-effective-date.dto";
import type { AssignProjectAffiliateDto } from "./dto/assign-project-affiliate.dto";
import type { AssignProjectSelfOperatedGeneralContractorDto } from "./dto/assign-project-self-operated-general-contractor.dto";
import {
  isUniqueConstraintError,
  type ProjectDependencies,
  requiredTrimmed,
  unique
} from "./project-common";
import { autoActivateProjectOperatingLedgerIfReadyInTransaction } from "./project-operating-activation";
import { translateOperatingProfileConstraint } from "./project-operating-constraint";

const ROLE_LABELS: Record<RoleKey, string> = {
  chairman: "董事长",
  general_manager: "总经理",
  deputy_general_manager: "副总经理",
  project_manager: "项目经理",
  contract_director: "合同部主管",
  contract_staff: "合同员",
  budget_director: "预算部主管",
  budget_staff: "预算员",
  finance_director: "财务主管",
  finance_staff: "出纳",
  finance_accountant: "会计",
  material_director: "物资主管",
  material_staff: "物资员",
  engineering_department_member: "公司工程技术部成员",
  engineering_department_director: "公司工程技术部部长",
  engineering_director: "项目总工",
  engineering_foreman: "施工员",
  engineering_tech: "技术负责人",
  comprehensive_director: "综合部主管",
  comprehensive_staff: "综合部综合员",
  employee: "员工",
  super_admin: "系统管理员"
};

export async function getAffiliateMappingReport(deps: Pick<ProjectDependencies, "prisma">) {
  const [projects, assignments] = await Promise.all([
    deps.prisma.project.findMany({
      where: { isActive: true, contractingMode: { not: "self_operated" } },
      select: { id: true, code: true, name: true, contractingMode: true },
      orderBy: [{ code: "asc" }, { name: "asc" }]
    }),
    deps.prisma.projectAffiliateAssignment.findMany({
      where: { endedAt: null, assignmentKind: "external_affiliate" },
      select: {
        id: true,
        projectId: true,
        businessPartyVersionId: true,
        affiliateNameSnapshot: true,
        affiliateCreditCodeSnapshot: true,
        effectiveFrom: true
      },
      orderBy: [{ projectId: "asc" }, { effectiveFrom: "desc" }, { id: "asc" }]
    })
  ]);
  const externalEligibleProjects = projects.filter(
    (project) => (project as { contractingMode?: string }).contractingMode !== "self_operated"
  );
  const assignmentsByProject = new Map<string, typeof assignments>();
  for (const assignment of assignments) {
    const rows = assignmentsByProject.get(assignment.projectId) ?? [];
    rows.push(assignment);
    assignmentsByProject.set(assignment.projectId, rows);
  }

  const rows = externalEligibleProjects.map((project) => {
    const current = assignmentsByProject.get(project.id) ?? [];
    const ready = current.length === 1 ? current[0] : null;
    return {
      projectId: project.id,
      projectCode: project.code,
      projectName: project.name,
      status: current.length === 0 ? "missing" : current.length === 1 ? "ready" : "conflict",
      affiliateName: ready?.affiliateNameSnapshot ?? null,
      affiliateCreditCode: ready?.affiliateCreditCodeSnapshot ?? null,
      businessPartyVersionId: ready?.businessPartyVersionId ?? null,
      effectiveFrom: ready?.effectiveFrom.toISOString() ?? null,
      currentAssignmentIds: current.map((assignment) => assignment.id)
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    rows,
    summary: {
      ready: rows.filter((row) => row.status === "ready").length,
      missing: rows.filter((row) => row.status === "missing").length,
      conflict: rows.filter((row) => row.status === "conflict").length
    }
  };
}

export async function assignAffiliate(
  deps: Pick<ProjectDependencies, "audit" | "masterDataAccess" | "prisma">,
  projectId: string,
  actorUserId: string,
  input: AssignProjectAffiliateDto
) {
  const businessPartyVersionId = requiredTrimmed(
    input.businessPartyVersionId,
    "施工企业版本不能为空"
  );
  const changeReason = requiredTrimmed(
    input.changeReason,
    "施工企业配置或变更原因不能为空"
  );
  const effectiveFrom = new Date(input.effectiveFrom);
  if (Number.isNaN(effectiveFrom.getTime())) {
    throw new BadRequestException("施工企业生效时间格式不正确");
  }
  if (effectiveFrom.getTime() > Date.now()) {
    throw new BadRequestException("施工企业生效时间不能晚于当前时间");
  }

  try {
    return await deps.prisma.$transaction(async (tx) => {
      await deps.masterDataAccess.assertCanMaintain(actorUserId, tx);
      const [project] = await tx.$queryRaw<Array<{
        id: string;
        isActive: boolean;
        contractingMode?: string | null;
        generalContractorCompanyEntityId?: string | null;
        constructionEnterpriseLockedAt: Date | null;
        operatingLedgerEffectiveDate: Date | null;
      }>>(Prisma.sql`
          SELECT "id", "isActive", "contractingMode", "generalContractorCompanyEntityId", "constructionEnterpriseLockedAt", "operatingLedgerEffectiveDate"
          FROM "Project"
          WHERE "id" = ${projectId}
          FOR UPDATE
        `);
      if (!project?.isActive) {
        throw new NotFoundException("项目不存在或已停用，不能配置施工企业");
      }
      if (
        project.contractingMode === "self_operated" ||
        (project.generalContractorCompanyEntityId !== undefined &&
          project.generalContractorCompanyEntityId !== null)
      ) {
        throw new BadRequestException("项目已绑定我方自营总包公司，不能再绑定外部施工企业");
      }

      const currentAssignments = await tx.$queryRaw<
        Array<{
          id: string;
          businessPartyId: string;
          businessPartyVersionId: string;
          effectiveFrom?: Date;
        }>
      >(Prisma.sql`
          SELECT "id", "businessPartyId", "businessPartyVersionId", "effectiveFrom"
          FROM "ProjectAffiliateAssignment"
          WHERE "projectId" = ${projectId} AND "endedAt" IS NULL
          ORDER BY "effectiveFrom" DESC, "id" ASC
          FOR UPDATE
        `);
      if (currentAssignments.length > 1) {
        throw new BadRequestException(
          "项目存在多个当前施工企业，不能直接覆盖；请先按人工清单消除冲突"
        );
      }
      const currentAssignment = currentAssignments[0];
      if (project.constructionEnterpriseLockedAt) {
        throw new BadRequestException(
          "项目已有正式经营事实，施工企业已经锁定，不能普通设置或更换"
        );
      }
      if (currentAssignment) {
        throw new BadRequestException("项目已绑定唯一施工企业，不能更换或重新绑定");
      }
      if (
        project.operatingLedgerEffectiveDate &&
        effectiveFrom.toISOString().slice(0, 10) >
          project.operatingLedgerEffectiveDate.toISOString().slice(0, 10)
      ) {
        throw new BadRequestException("施工企业生效日不得晚于经营账生效日");
      }

      const version = await tx.businessPartyVersion.findUnique({
        where: { id: businessPartyVersionId },
        select: { id: true, businessPartyId: true, snapshot: true }
      });
      if (!version) {
        throw new NotFoundException("所选施工企业版本不存在");
      }
      await lockMasterDataRow(tx, "BusinessParty", version.businessPartyId);
      const party = await tx.businessParty.findUnique({
        where: { id: version.businessPartyId },
        select: { id: true, status: true }
      });
      if (!party || party.status !== "active") {
        throw new BadRequestException("所选施工企业已停用，不能建立新的项目映射");
      }
      const snapshot = version.snapshot as {
        name?: unknown;
        unifiedSocialCreditCode?: unknown;
      };
      const affiliateNameSnapshot = requiredTrimmed(
        snapshot.name,
        "所选施工企业版本缺少企业名称，不能建立项目映射"
      );
      const affiliateCreditCodeSnapshot =
        typeof snapshot.unifiedSocialCreditCode === "string"
          ? snapshot.unifiedSocialCreditCode.trim() || null
          : null;

      if (project.contractingMode === "unconfigured") {
        await tx.project.update({
          where: { id: projectId },
          data: { contractingMode: "external_construction_enterprise" }
        });
      }

      const assignment = await tx.projectAffiliateAssignment.create({
        data: {
          projectId,
          assignmentKind: "external_affiliate",
          projectContractingMode: "external_construction_enterprise",
          businessPartyId: version.businessPartyId,
          businessPartyVersionId: version.id,
          affiliateNameSnapshot,
          affiliateCreditCodeSnapshot,
          effectiveFrom,
          changeReason,
          assignedByUserId: actorUserId
        }
      });
      await deps.audit.record(tx, {
        actorUserId,
        action: "project.affiliate_assignment.create",
        businessType: "project_affiliate_assignment",
        businessId: assignment.id,
        metadata: {
          projectId,
          previousAssignmentId: null,
          previousBusinessPartyVersionId: null,
          businessPartyId: version.businessPartyId,
          businessPartyVersionId: version.id,
          affiliateNameSnapshot,
          effectiveFrom: effectiveFrom.toISOString(),
          changeReason
        }
      });
      await autoActivateProjectOperatingLedgerIfReadyInTransaction(tx, {
        projectId,
        actorUserId,
        audit: deps.audit,
        triggerSource: "affiliate_assignment"
      });
      return assignment;
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new BadRequestException(
        "项目当前施工企业已被其他操作更新，请刷新项目经营档案后重试"
      );
    }
    throw error;
  }
}

function parseStrictEffectiveDate(rawValue: string, label: string): {
  effectiveFrom: Date;
  effectiveFromDateOnly: Date;
  effectiveFromDateStr: string;
} {
  const trimmed = requiredTrimmed(rawValue, `请选择${label}`);
  let effectiveFrom: Date;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    effectiveFrom = new Date(`${trimmed}T00:00:00.000Z`);
    if (
      Number.isNaN(effectiveFrom.getTime()) ||
      effectiveFrom.toISOString().slice(0, 10) !== trimmed
    ) {
      throw new BadRequestException(`${label}格式不正确`);
    }
  } else {
    effectiveFrom = new Date(trimmed);
    if (Number.isNaN(effectiveFrom.getTime())) {
      throw new BadRequestException(`${label}格式不正确`);
    }
  }
  if (effectiveFrom.getTime() > Date.now()) {
    throw new BadRequestException(`${label}不能晚于当前时间`);
  }
  const effectiveFromDateStr = effectiveFrom.toISOString().slice(0, 10);
  const effectiveFromDateOnly = new Date(`${effectiveFromDateStr}T00:00:00.000Z`);
  return { effectiveFrom, effectiveFromDateOnly, effectiveFromDateStr };
}

export async function adjustConstructionEnterpriseEffectiveDate(
  deps: Pick<ProjectDependencies, "audit" | "masterDataAccess" | "prisma">,
  projectId: string,
  actorUserId: string,
  input: AdjustProjectConstructionEnterpriseEffectiveDateDto
) {
  const changeReason = requiredTrimmed(
    input.changeReason,
    "请填写施工企业生效日调整原因"
  );
  if (changeReason.length > 500) {
    throw new BadRequestException("施工企业生效日调整原因最多 500 字");
  }
  const { effectiveFromDateOnly, effectiveFromDateStr } = parseStrictEffectiveDate(
    input.effectiveFrom,
    "施工企业生效日期"
  );

  return translateOperatingProfileConstraint(
    deps.prisma.$transaction(async (tx) => {
      await deps.masterDataAccess.assertCanMaintain(actorUserId, tx);
      const [project] = await tx.$queryRaw<
        Array<{
          id: string;
          isActive: boolean;
          contractingMode?: string | null;
          generalContractorCompanyEntityId?: string | null;
          operatingLedgerEffectiveDate: Date | null;
        }>
      >(Prisma.sql`
        SELECT "id", "isActive", "contractingMode", "generalContractorCompanyEntityId", "operatingLedgerEffectiveDate"
        FROM "Project"
        WHERE "id" = ${projectId}
        FOR UPDATE
      `);
      if (!project?.isActive) {
        throw new NotFoundException("项目不存在或已停用，不能调整施工企业生效日");
      }
      if (
        project.contractingMode === "self_operated" ||
        (project.generalContractorCompanyEntityId !== undefined &&
          project.generalContractorCompanyEntityId !== null)
      ) {
        throw new BadRequestException("自营总包项目无外部施工企业档案，不能调整施工企业生效日");
      }

      const currentAssignments = await tx.$queryRaw<
        Array<{
          id: string;
          assignmentKind: string;
          businessPartyId: string;
          businessPartyVersionId: string;
          affiliateNameSnapshot: string;
          affiliateCreditCodeSnapshot: string | null;
          effectiveFrom: Date;
        }>
      >(Prisma.sql`
        SELECT "id", "assignmentKind", "businessPartyId", "businessPartyVersionId",
               "affiliateNameSnapshot", "affiliateCreditCodeSnapshot", "effectiveFrom"
        FROM "ProjectAffiliateAssignment"
        WHERE "projectId" = ${projectId}
          AND "assignmentKind" = 'external_affiliate'
          AND "endedAt" IS NULL
        ORDER BY "effectiveFrom" DESC, "id" ASC
        FOR UPDATE
      `);
      if (currentAssignments.length > 1) {
        throw new BadRequestException(
          "项目存在多个当前施工企业，不能直接调整生效日；请先按人工清单消除冲突"
        );
      }
      const currentAssignment = currentAssignments[0];
      if (!currentAssignment) {
        throw new BadRequestException("项目尚未绑定施工企业，请先在「项目设置」中完成绑定");
      }

      const currentEffectiveFrom = new Date(currentAssignment.effectiveFrom);
      const currentDateStr = currentEffectiveFrom.toISOString().slice(0, 10);
      if (effectiveFromDateOnly.getTime() >= currentEffectiveFrom.getTime()) {
        throw new BadRequestException(
          `新的施工企业生效日必须早于当前生效日（${currentDateStr}），仅支持向前调早`
        );
      }

      if (
        project.operatingLedgerEffectiveDate &&
        effectiveFromDateStr > project.operatingLedgerEffectiveDate.toISOString().slice(0, 10)
      ) {
        throw new BadRequestException("施工企业生效日不得晚于经营账生效日");
      }

      const overlappingHistorical = await tx.$queryRaw<Array<{ id: string; endedAt: Date }>>(
        Prisma.sql`
          SELECT "id", "endedAt"
          FROM "ProjectAffiliateAssignment"
          WHERE "projectId" = ${projectId}
            AND "id" <> ${currentAssignment.id}
            AND "endedAt" IS NOT NULL
            AND "endedAt" > ${effectiveFromDateOnly}
          ORDER BY "endedAt" DESC
          LIMIT 1
        `
      );
      if (overlappingHistorical.length > 0) {
        throw new BadRequestException("施工企业生效日不能早于历史施工企业记录的结束时间");
      }

      const updated = await tx.projectAffiliateAssignment.update({
        where: { id: currentAssignment.id },
        data: {
          effectiveFrom: effectiveFromDateOnly,
          changeReason
        }
      });

      await deps.audit.record(tx, {
        actorUserId,
        action: "project.affiliate_assignment.adjust_effective_date",
        businessType: "project_affiliate_assignment",
        businessId: updated.id,
        metadata: {
          projectId,
          businessPartyId: currentAssignment.businessPartyId,
          businessPartyVersionId: currentAssignment.businessPartyVersionId,
          affiliateNameSnapshot: currentAssignment.affiliateNameSnapshot,
          previousEffectiveFrom: currentEffectiveFrom.toISOString(),
          previousEffectiveDate: currentDateStr,
          newEffectiveFrom: effectiveFromDateOnly.toISOString(),
          newEffectiveDate: effectiveFromDateStr,
          changeReason
        }
      });

      return {
        assignmentId: updated.id,
        businessPartyId: updated.businessPartyId,
        businessPartyVersionId: updated.businessPartyVersionId,
        name: updated.affiliateNameSnapshot,
        creditCode: updated.affiliateCreditCodeSnapshot,
        previousEffectiveFrom: currentDateStr,
        effectiveFrom: effectiveFromDateStr
      };
    })
  );
}

export async function assignSelfOperatedGeneralContractor(
  deps: Pick<ProjectDependencies, "audit" | "masterDataAccess" | "prisma">,
  projectId: string,
  actorUserId: string,
  input: AssignProjectSelfOperatedGeneralContractorDto
) {
  const companyEntityId = requiredTrimmed(
    input.companyEntityId,
    "请选择我方自营总包公司"
  );
  const changeReason = requiredTrimmed(
    input.changeReason,
    "自营总包绑定依据及原因不能为空"
  );
  const { effectiveFromDateOnly, effectiveFromDateStr } = parseStrictEffectiveDate(
    input.effectiveFrom,
    "自营总包生效日期"
  );

  return translateOperatingProfileConstraint(
    deps.prisma.$transaction(async (tx) => {
      await deps.masterDataAccess.assertCanMaintain(actorUserId, tx);
      const [project] = await tx.$queryRaw<
        Array<{
          id: string;
          isActive: boolean;
          contractingMode: string;
          generalContractorCompanyEntityId: string | null;
          constructionEnterpriseLockedAt: Date | null;
          operatingLedgerEffectiveDate: Date | null;
        }>
      >(Prisma.sql`
        SELECT "id", "isActive", "contractingMode", "generalContractorCompanyEntityId",
               "constructionEnterpriseLockedAt", "operatingLedgerEffectiveDate"
        FROM "Project"
        WHERE "id" = ${projectId}
        FOR UPDATE
      `);
      if (!project?.isActive) {
        throw new NotFoundException("项目不存在或已停用，不能绑定我方自营总包公司");
      }
      if (
        project.contractingMode === "self_operated" ||
        project.generalContractorCompanyEntityId !== null
      ) {
        throw new BadRequestException("项目已绑定我方自营总包公司，不能重复绑定或更换总包公司");
      }
      if (project.contractingMode !== "unconfigured") {
        throw new BadRequestException("项目已绑定外部施工企业，不能切换为我方自营总包模式");
      }
      if (project.constructionEnterpriseLockedAt !== null) {
        throw new BadRequestException("项目总包主体已锁定，不能绑定我方自营总包公司");
      }

      const existingAssignments = await tx.$queryRaw<
        Array<{ id: string; assignmentKind?: string | null; endedAt?: Date | null }>
      >(Prisma.sql`
        SELECT "id", "assignmentKind", "endedAt"
        FROM "ProjectAffiliateAssignment"
        WHERE "projectId" = ${projectId}
        FOR UPDATE
      `);
      if (existingAssignments.length > 0) {
        throw new BadRequestException("项目已存在施工企业绑定记录，不能切换为我方自营总包模式");
      }
      if (
        project.operatingLedgerEffectiveDate &&
        effectiveFromDateStr > project.operatingLedgerEffectiveDate.toISOString().slice(0, 10)
      ) {
        throw new BadRequestException("自营总包生效日不得晚于经营账生效日");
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
        throw new BadRequestException("所选我方公司不存在、资料不完整或已停用，不能作为项目自营总包公司");
      }
      const companyVersion = await tx.companyEntityVersion.findUnique({
        where: {
          companyEntityId_versionNo: {
            companyEntityId: company.id,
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
      const companyNameSnapshot = requiredTrimmed(
        companyVersion.name,
        "所选我方公司版本缺少公司名称，不能作为项目自营总包公司"
      );
      const companyCreditCodeSnapshot =
        typeof companyVersion.unifiedSocialCreditCode === "string"
          ? companyVersion.unifiedSocialCreditCode.trim() || null
          : null;

      const existingParticipants = await tx.projectParticipatingCompany.findMany({
        where: { projectId, companyEntityId: company.id },
        orderBy: [{ effectiveFrom: "asc" }, { id: "asc" }],
        select: { id: true, effectiveFrom: true, endedAt: true }
      });
      const hasCoveringParticipant = existingParticipants.some(
        (participant) =>
          participant.endedAt === null &&
          participant.effectiveFrom.toISOString().slice(0, 10) <= effectiveFromDateStr
      );
      if (existingParticipants.length > 0 && !hasCoveringParticipant) {
        throw new BadRequestException(
          "所选总包公司在本项目已有参与期间记录，但生效日晚于总包生效日或已设置停止日期，请先处理参与期间后再绑定自营总包公司"
        );
      }

      const lockedAt = new Date();
      await tx.project.update({
        where: { id: projectId },
        data: {
          contractingMode: "self_operated",
          generalContractorCompanyEntityId: company.id,
          generalContractorCompanyEntityVersionId: companyVersion.id,
          constructionEnterpriseLockedAt: lockedAt
        }
      });

      const anchor = await tx.projectAffiliateAssignment.create({
        data: {
          projectId,
          assignmentKind: "self_operated_anchor",
          projectContractingMode: "self_operated",
          sourceCompanyEntityId: company.id,
          sourceCompanyEntityVersionId: companyVersion.id,
          businessPartyId: company.id,
          businessPartyVersionId: companyVersion.id,
          affiliateNameSnapshot: companyNameSnapshot,
          affiliateCreditCodeSnapshot: companyCreditCodeSnapshot,
          effectiveFrom: effectiveFromDateOnly,
          changeReason,
          assignedByUserId: actorUserId
        }
      });

      let autoAddedParticipatingCompany = false;
      if (!hasCoveringParticipant) {
        const autoReason = "绑定项目自营总包公司自动加入";
        const participant = await tx.projectParticipatingCompany.create({
          data: {
            projectId,
            companyEntityId: company.id,
            companyEntityVersionId: companyVersion.id,
            companyNameSnapshot,
            companyCreditCodeSnapshot: companyVersion.unifiedSocialCreditCode,
            effectiveFrom: effectiveFromDateOnly,
            endedAt: null,
            changeReason: autoReason,
            addedByUserId: actorUserId
          }
        });
        await deps.audit.record(tx, {
          actorUserId,
          action: "project.participating_company.add",
          businessType: "project_participating_company",
          businessId: participant.id,
          metadata: {
            projectId,
            companyEntityId: company.id,
            companyEntityVersionId: companyVersion.id,
            effectiveFrom: effectiveFromDateStr,
            changeReason: autoReason,
            autoAddedBySelfOperatedGeneralContractor: true
          }
        });
        autoAddedParticipatingCompany = true;
      }

      await deps.audit.record(tx, {
        actorUserId,
        action: "project.self_operated_general_contractor.assign",
        businessType: "project",
        businessId: projectId,
        metadata: {
          projectId,
          contractingMode: "self_operated",
          companyEntityId: company.id,
          companyEntityVersionId: companyVersion.id,
          companyNameSnapshot,
          companyCreditCodeSnapshot,
          anchorAssignmentId: anchor.id,
          effectiveFrom: effectiveFromDateStr,
          changeReason,
          autoAddedParticipatingCompany
        }
      });

      const activatedDate = await autoActivateProjectOperatingLedgerIfReadyInTransaction(tx, {
        projectId,
        actorUserId,
        audit: deps.audit,
        triggerSource: "self_operated_general_contractor"
      });

      return {
        projectId,
        contractingMode: "self_operated" as const,
        generalContractorCompany: {
          companyEntityId: company.id,
          companyEntityVersionId: companyVersion.id,
          name: companyNameSnapshot,
          creditCode: companyCreditCodeSnapshot,
          effectiveFrom: effectiveFromDateStr,
          lockedAt: lockedAt.toISOString(),
          isLocked: true
        },
        autoAddedParticipatingCompany,
        operatingLedgerEffectiveDate:
          activatedDate?.toISOString().slice(0, 10) ??
          project.operatingLedgerEffectiveDate?.toISOString().slice(0, 10) ??
          null
      };
    })
  );
}

const EXECUTIVE_PROTECTED_ROLES = new Set<RoleKey>([
  "chairman",
  "general_manager",
  "deputy_general_manager"
]);

const EXECUTIVE_PHONE_VIEWER_ROLES = new Set<RoleKey>([
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "comprehensive_director",
  "super_admin"
]);

function maskRosterPhone(phone: string | null | undefined): string {
  const trimmed = typeof phone === "string" ? phone.trim() : "";
  if (!trimmed) return "";
  if (trimmed.length >= 7) {
    return `${trimmed.slice(0, 3)}****${trimmed.slice(-4)}`;
  }
  if (trimmed.length >= 3) {
    return `${trimmed.slice(0, 1)}***${trimmed.slice(-1)}`;
  }
  return "***";
}

export async function listRoster(deps: Pick<ProjectDependencies, "prisma">, userId: string) {
  const visibility = new ProjectVisibilityService(deps.prisma);
  const visibleProjectIds = await visibility.visibleProjectIds(userId);
  if (!visibleProjectIds.length) return [];
  const projects = await deps.prisma.project.findMany({
    where: { isActive: true, id: { in: visibleProjectIds } },
    select: { id: true, code: true, name: true },
    orderBy: [{ code: "asc" }, { name: "asc" }]
  });
  const projectIds = projects.map((project) => project.id);
  if (!projectIds.length) return [];

  const [actorRolesByProject, memberRows, rosterRows, legacyRows] = await Promise.all([
    visibility.effectiveRoleKeysByProject(userId, projectIds),
    deps.prisma.projectMember.findMany({ where: { projectId: { in: projectIds } } }),
    deps.prisma.projectRosterMember.findMany({ where: { projectId: { in: projectIds } } }),
    deps.prisma.userPosition.findMany({ where: { projectId: { in: projectIds } } })
  ]);
  const rosterKeys = new Set([
    ...rosterRows.map((member) => `${member.projectId}:${member.userId}`),
    ...memberRows.map((member) => `${member.projectId}:${member.userId}`),
    ...legacyRows.map((member) => `${member.projectId}:${member.userId}`)
  ]);
  const userIds = unique([...rosterRows, ...memberRows, ...legacyRows].map((member) => member.userId));
  const users = userIds.length
    ? await deps.prisma.user.findMany({
        where: { id: { in: userIds }, isActive: true },
        select: { id: true, name: true, phone: true }
      })
    : [];
  const userById = new Map(users.map((user) => [user.id, user]));
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const rolesByProjectUser = new Map<string, Set<RoleKey>>();
  const addRole = (projectId: string, rowUserId: string, roleKey: RoleKey | undefined) => {
    if (!roleKey) return;
    const key = `${projectId}:${rowUserId}`;
    const next = new Set(rolesByProjectUser.get(key));
    next.add(roleKey);
    rolesByProjectUser.set(key, next);
  };

  memberRows.forEach((member) => addRole(member.projectId, member.userId, member.positionKey as RoleKey));

  const globalAssignments = userIds.length
    ? await deps.prisma.userPosition.findMany({
        where: { userId: { in: userIds }, projectId: null }
      })
    : [];
  const globalPositionIds = unique([...globalAssignments, ...legacyRows].map((assignment) => assignment.positionId));
  const globalPositions = globalPositionIds.length
    ? await deps.prisma.position.findMany({ where: { id: { in: globalPositionIds } } })
    : [];
  const globalPositionById = new Map(
    globalPositions.map((position) => [position.id, { key: position.key as RoleKey, name: position.name }])
  );
  const globalRolesByUser = new Map<string, Array<{ key: RoleKey; name: string }>>();
  for (const assignment of globalAssignments) {
    const position = globalPositionById.get(assignment.positionId);
    if (!position) continue;
    const roles = globalRolesByUser.get(assignment.userId) ?? [];
    if (!roles.some((role) => role.key === position.key)) roles.push(position);
    globalRolesByUser.set(assignment.userId, roles);
  }
  const legacyByProjectUser = new Map<string, { keys: Set<RoleKey>; names: Set<string> }>();
  for (const assignment of legacyRows) {
    const key = `${assignment.projectId}:${assignment.userId}`;
    const legacy = legacyByProjectUser.get(key) ?? { keys: new Set<RoleKey>(), names: new Set<string>() };
    const position = globalPositionById.get(assignment.positionId);
    if (position && ROLE_LABELS[position.key]) legacy.keys.add(position.key);
    legacy.names.add(position?.name ?? "未识别旧岗位");
    legacyByProjectUser.set(key, legacy);
  }

  return Array.from(rosterKeys)
    .map((key) => {
      const [projectId, rowUserId] = key.split(":");
      const project = projectById.get(projectId);
      const user = userById.get(rowUserId);
      if (!project || !user) return null;
      const positions = Array.from(rolesByProjectUser.get(key) ?? []);
      const globalRoles = (globalRolesByUser.get(rowUserId) ?? []).sort((left, right) =>
        left.name.localeCompare(right.name, "zh-CN")
      );
      const projectPositionNames = positions.map((role) => ROLE_LABELS[role] ?? "未识别项目岗位");
      const legacy = legacyByProjectUser.get(key);
      const actorRoles = actorRolesByProject.get(project.id) ?? [];
      const isSelf = user.id === userId;
      const actorIsOrdinaryEmployee = actorRoles.every((role) => role === "employee");
      const targetIsExecutive =
        globalRoles.some((role) => EXECUTIVE_PROTECTED_ROLES.has(role.key)) ||
        positions.some((role) => EXECUTIVE_PROTECTED_ROLES.has(role));
      const actorCanViewExecutivePhone = actorRoles.some((role) =>
        EXECUTIVE_PHONE_VIEWER_ROLES.has(role)
      );
      const showPlainPhone =
        isSelf || (!actorIsOrdinaryEmployee && (!targetIsExecutive || actorCanViewExecutivePhone));
      return {
        projectId: project.id,
        projectCode: project.code,
        projectName: project.name,
        userId: user.id,
        name: user.name,
        phone: showPlainPhone ? (user.phone ?? "") : maskRosterPhone(user.phone),
        positionKeys: positions,
        positionNames: projectPositionNames,
        globalPositionNames: globalRoles.map((role) => role.name),
        projectPositionNames,
        ...(legacy ? { needsReconciliation: true as const, legacySource: "user_position" as const,
          legacyPositionKeys: [...legacy.keys].sort(), legacyPositionNames: [...legacy.names].sort() } : {})
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null)
    .sort((left, right) =>
      `${left.projectCode}-${left.name}`.localeCompare(
        `${right.projectCode}-${right.name}`,
        "zh-CN"
      )
    );
}
