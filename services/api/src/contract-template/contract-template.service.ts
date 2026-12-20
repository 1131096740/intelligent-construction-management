import { CompanyRoleResolverService, COMPANY_ROLE_RESOLUTION_ERROR } from "../auth/company-role-resolver.service";
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import {
  validateContractTemplateSchema,
  type ContractTemplateSchema,
  type DetailActionReadModel
} from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { RICH_TEMPLATE_STORAGE_TYPE } from "../contract-html-document/contract-rich-template.store";
import { lockBusinessTemplateVersion } from "./contract-template-locks";

const USAGE_FIELD_TYPES = new Set([
  "text",
  "long_text",
  "number",
  "money",
  "date",
  "single_select",
  "multi_select",
  "boolean"
]);
const USAGE_BILL_AMOUNT_ROLES = new Set([
  "included",
  "reference",
  "non_priced",
  "provisional"
]);
const USAGE_PRICING_MODES = new Set(["tax_inclusive", "tax_exclusive"]);
const USAGE_COLUMN_TYPES = new Set(["text", "number", "boolean"]);
const USAGE_VALIDATION_LEVELS = new Set(["block", "warning"]);

@Injectable()
export class ContractTemplateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService
  ) {}

  async assertCanMaintainBusinessEntry(actorUserId: string) {
    await this.assertTemplateMaintenanceRole(this.prisma, actorUserId);
  }

  // ---------------------------------------------------------------------------
  // Global role check
  // ---------------------------------------------------------------------------

  private async currentTemplateRoles(
    tx: Pick<Prisma.TransactionClient, "user" | "userPosition" | "position">,
    actorUserId: string
  ): Promise<string[]> {
    try { return await new CompanyRoleResolverService(this.prisma).resolveActiveRoleScopesInTransaction(tx, actorUserId); }
    catch { throw new ForbiddenException(COMPANY_ROLE_RESOLUTION_ERROR); }
  }

  private async assertGlobalRole(
    tx: Pick<Prisma.TransactionClient, "user" | "userPosition" | "position">,
    actorUserId: string,
    roleKey: string
  ): Promise<void> {
    if (!(await this.currentTemplateRoles(tx, actorUserId)).includes(roleKey)) throw new ForbiddenException(this.roleErrorMessage(roleKey));
  }

  private async assertTemplateMaintenanceRole(
    tx: Pick<Prisma.TransactionClient, "user" | "userPosition" | "position">,
    actorUserId: string
  ): Promise<string[]> {
    const roles = await this.currentTemplateRoles(tx, actorUserId);
    if (!roles.includes("contract_director")) throw new ForbiddenException("只有合同主管可以维护模板");
    return roles;
  }

  private async assertTemplateReadRole(
    tx: Pick<Prisma.TransactionClient, "user" | "userPosition" | "position">,
    actorUserId: string
  ): Promise<string[]> {
    const roles = await this.currentTemplateRoles(tx, actorUserId);
    if (!roles.some(role => role === "contract_staff" || role === "contract_director" || role === "chairman")) throw new ForbiddenException("当前账号无权读取合同模板");
    return roles;
  }

  private roleErrorMessage(roleKey: string) {
    return roleKey === "contract_staff"
      ? "只有合同经办人可以执行该模板操作"
      : "只有合同主管可以执行该模板操作";
  }

  private discardReadModel(
    version: {
      status: string;
      submittedByUserId?: string | null;
      publishedAt?: Date | null;
      stoppedAt?: Date | null;
      revokedAt?: Date | null;
    },
    referenceReason: string | null,
    canMaintain: boolean
  ): { availableActions: DetailActionReadModel[]; blockedReasons: string[] } {
    const blockedReasons: string[] = [];
    if (!canMaintain) blockedReasons.push("当前账号没有模板维护权限");
    if (version.status === "discarded") blockedReasons.push("该草稿版本已废弃");
    else if (version.status !== "draft") blockedReasons.push("只有从未提交的草稿版本可以废弃");
    if (version.submittedByUserId || version.publishedAt || version.stoppedAt || version.revokedAt) {
      blockedReasons.push("该版本已形成提交、发布、停用或撤销历史");
    }
    if (referenceReason) blockedReasons.push(referenceReason);
    return {
      availableActions: [{
        key: "discard_version",
        label: "废弃草稿版本",
        kind: "danger",
        enabled: blockedReasons.length === 0,
        disabledReason: blockedReasons.length ? blockedReasons.join("；") : null,
        requiresComment: true
      }],
      blockedReasons
    };
  }

  private versionActionReadModel(
    version: {
      status: string;
      submittedByUserId?: string | null;
      publishedAt?: Date | null;
      stoppedAt?: Date | null;
      revokedAt?: Date | null;
    },
    referenceReason: string | null,
    canMaintain: boolean,
    canRiskStop: boolean,
    hasActiveMapping: boolean
  ): { availableActions: DetailActionReadModel[]; blockedReasons: string[] } {
    const discard = this.discardReadModel(version, referenceReason, canMaintain);
    const riskStopBlockedReasons: string[] = [];
    if (!canRiskStop) {
      riskStopBlockedReasons.push("只有合同主管可以风险停用已发布模板版本");
    }
    if (version.status !== "published") {
      riskStopBlockedReasons.push("只有已发布的业务模板版本可以风险停用");
    }
    if (hasActiveMapping) {
      riskStopBlockedReasons.push("该模板版本仍有启用的业务场景映射，请先停用映射");
    }
    return {
      availableActions: [
        ...discard.availableActions,
        {
          key: "risk_stop",
          label: "风险停用",
          kind: "danger",
          enabled: riskStopBlockedReasons.length === 0,
          disabledReason: riskStopBlockedReasons.length
            ? riskStopBlockedReasons.join("；")
            : null
        }
      ],
      blockedReasons: discard.blockedReasons
    };
  }

  private async standardClauseReference(
    tx: { $queryRaw<T>(query: Prisma.Sql): Promise<T> },
    versionId: string
  ) {
    const [reference] = await tx.$queryRaw<Array<{ referenced: boolean }>>(Prisma.sql`
      SELECT (
        EXISTS (
          SELECT 1 FROM "ContractBusinessTemplateVersion"
          WHERE "clauseSchema" @> jsonb_build_array(jsonb_build_object('standardClauseVersionId', ${versionId}))
        ) OR EXISTS (
          SELECT 1 FROM "ContractVersion"
          WHERE "templateSnapshot" @> jsonb_build_object('clauseSchema', jsonb_build_array(jsonb_build_object('standardClauseVersionId', ${versionId})))
        ) OR EXISTS (
          SELECT 1 FROM "ContractVersion"
          WHERE "clauseSnapshot" @> jsonb_build_array(jsonb_build_object('standardClauseVersionId', ${versionId}))
        )
      ) AS referenced
    `);
    return Boolean(reference?.referenced);
  }

  // ---------------------------------------------------------------------------
  // Schema helpers
  // ---------------------------------------------------------------------------

  private versionToSchema(v: {
    fieldSchema: unknown;
    billSchema: unknown;
    clauseSchema: unknown;
    attachmentSchema: unknown;
    validationSchema: unknown;
  }): ContractTemplateSchema {
    return {
      fields: v.fieldSchema as ContractTemplateSchema["fields"],
      bills: v.billSchema as ContractTemplateSchema["bills"],
      clauses: v.clauseSchema as ContractTemplateSchema["clauses"],
      attachments: v.attachmentSchema as ContractTemplateSchema["attachments"],
      validations: v.validationSchema as ContractTemplateSchema["validations"],
      supplementChangePolicy: (v as { supplementChangePolicy?: ContractTemplateSchema["supplementChangePolicy"] }).supplementChangePolicy
    };
  }

  publishedUsagePreview(v: {
    fieldSchema: unknown;
    billSchema: unknown;
    clauseSchema: unknown;
    attachmentSchema: unknown;
    validationSchema: unknown;
  }) {
    try {
      const schema = this.versionToSchema(v);
      validateContractTemplateSchema(schema);
      const hasText = (value: unknown): value is string =>
        typeof value === "string" && value.trim().length > 0;
      if (
        !Array.isArray(schema.fields) ||
        !Array.isArray(schema.bills) ||
        !Array.isArray(schema.clauses) ||
        !Array.isArray(schema.attachments) ||
        !Array.isArray(schema.validations) ||
        !schema.fields.every(
          (field) =>
            field !== null &&
            typeof field === "object" &&
            hasText(field.label) &&
            USAGE_FIELD_TYPES.has(field.type) &&
            (field.required === undefined || typeof field.required === "boolean") &&
            (field.group === undefined || hasText(field.group))
        ) ||
        !schema.bills.every(
          (bill) =>
            bill !== null &&
            typeof bill === "object" &&
            hasText(bill.name) &&
            USAGE_BILL_AMOUNT_ROLES.has(bill.amountRole) &&
            USAGE_PRICING_MODES.has(bill.pricingMode) &&
            Array.isArray(bill.columns) &&
            bill.columns.every(
              (column) =>
                column !== null &&
                typeof column === "object" &&
                hasText(column.label) &&
                USAGE_COLUMN_TYPES.has(column.type) &&
                (column.required === undefined || typeof column.required === "boolean")
            )
        ) ||
        !schema.clauses.every(
          (clause) =>
            clause !== null &&
            typeof clause === "object" &&
            hasText(clause.title) &&
            (clause.required === undefined || typeof clause.required === "boolean")
        ) ||
        !schema.attachments.every(
          (attachment) =>
            attachment !== null &&
            typeof attachment === "object" &&
            hasText(attachment.name) &&
            typeof attachment.required === "boolean" &&
            (attachment.mustBeValid === undefined ||
              typeof attachment.mustBeValid === "boolean")
        ) ||
        !schema.validations.every(
          (validation) =>
            validation !== null &&
            typeof validation === "object" &&
            USAGE_VALIDATION_LEVELS.has(validation.level) &&
            hasText(validation.message)
        )
      ) {
        throw new Error("模板结构预览数据异常");
      }
      return {
        fields: schema.fields.map((field) => ({
          label: field.label,
          type: field.type,
          required: field.required === true,
          ...(typeof field.group === "string" && field.group.trim()
            ? { group: field.group }
            : {}),
          conditional: field.visibleWhen !== undefined
        })),
        bills: schema.bills.map((bill) => ({
          name: bill.name,
          amountRole: bill.amountRole,
          pricingMode: bill.pricingMode,
          columns: bill.columns.map((column) => ({
            label: column.label,
            type: column.type,
            required: column.required === true
          }))
        })),
        clauses: schema.clauses.map((clause) => ({
          title: clause.title,
          required: clause.required === true
        })),
        attachments: schema.attachments.map((attachment) => ({
          name: attachment.name,
          required: attachment.required,
          mustBeValid: attachment.mustBeValid === true
        })),
        validations: schema.validations.map((validation) => ({
          level: validation.level,
          message: validation.message
        }))
      };
    } catch {
      throw new BadRequestException("已发布业务模板结构异常，请联系合同部主管处理");
    }
  }

  // ---------------------------------------------------------------------------
  // Business template read
  // ---------------------------------------------------------------------------

  async listPublished(contractTypeKey?: string) {
    return this.prisma.$transaction(
      async (tx) => {
        const publishedVersions = await tx.contractBusinessTemplateVersion.findMany({
          where: { status: "published" },
          select: {
            id: true,
            templateId: true,
            versionNo: true,
            fieldSchema: true,
            billSchema: true,
            clauseSchema: true,
            attachmentSchema: true,
            validationSchema: true
          },
          orderBy: { versionNo: "desc" }
        });
        const versionByTemplateId = new Map<
          string,
          {
            id: string;
            templateId: string;
            versionNo: number;
            fieldSchema: unknown;
            billSchema: unknown;
            clauseSchema: unknown;
            attachmentSchema: unknown;
            validationSchema: unknown;
          }
        >();
        for (const version of publishedVersions as Array<{
          id: string;
          templateId: string;
          versionNo: number;
          fieldSchema: unknown;
          billSchema: unknown;
          clauseSchema: unknown;
          attachmentSchema: unknown;
          validationSchema: unknown;
        }>) {
          if (!versionByTemplateId.has(version.templateId)) {
            versionByTemplateId.set(version.templateId, version);
          }
        }
        const publishedTemplateIds = [...versionByTemplateId.keys()];
        if (!publishedTemplateIds.length) {
          return [];
        }
        const templates = await tx.contractBusinessTemplate.findMany({
          where: {
            id: { in: publishedTemplateIds },
            NOT: { contractTypeKey: RICH_TEMPLATE_STORAGE_TYPE },
            ...(contractTypeKey ? { contractTypeKey } : {})
          },
          select: {
            id: true,
            code: true,
            businessCode: true,
            name: true,
            contractTypeKey: true
          },
          orderBy: { createdAt: "asc" }
        });
        return templates.map((template) => {
          const version = versionByTemplateId.get(template.id);
          if (!version) {
            throw new BadRequestException("已发布业务模板版本数据异常，请联系合同部主管处理");
          }
          return {
            id: template.id,
            code: template.code,
            businessCode: template.businessCode,
            name: template.name,
            contractTypeKey: template.contractTypeKey,
            status: "published",
            versionId: version.id,
            versionNo: version.versionNo,
            usagePreview: this.publishedUsagePreview(version)
          };
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
  }

  async getTemplate(templateId: string, actorUserId: string, includeHistory = false) {
    return this.prisma.$transaction(async (tx) => {
      const roleKeys = await this.assertTemplateReadRole(tx, actorUserId);
      const template = await tx.contractBusinessTemplate.findUnique({ where: { id: templateId } });
      if (!template || template.contractTypeKey === RICH_TEMPLATE_STORAGE_TYPE || (!includeHistory && template.status === "discarded")) {
        throw new NotFoundException("业务模板不存在");
      }
      const versions = await tx.contractBusinessTemplateVersion.findMany({
        where: { templateId, ...(roleKeys.includes("contract_director") ? (includeHistory ? {} : { status: { not: "discarded" } }) : { status: { in: ["published", "stopped", "revoked"] } }) },
        orderBy: { versionNo: "desc" }
      });
      if (!roleKeys.includes("contract_director") && !versions.length) throw new NotFoundException("业务模板不存在");
      const actions = await Promise.all(versions.map(async (version) => {
        const [mapping, activeMapping, contract] = await Promise.all([
          tx.contractScenarioTemplateMapping.findFirst({
            where: { businessTemplateVersionId: version.id },
            select: { id: true }
          }),
          tx.contractScenarioTemplateMapping.findFirst({
            where: { businessTemplateVersionId: version.id, active: true },
            select: { id: true }
          }),
          tx.contractVersion.findFirst({
            where: { businessTemplateVersionId: version.id },
            select: { id: true }
          })
        ]);
        return this.versionActionReadModel(
          version,
          mapping || contract ? "该版本已被场景映射或合同引用" : null,
          true,
          roleKeys.includes("contract_director"),
          Boolean(activeMapping)
        );
      }));
      return {
        template,
        versions: versions.map((version, index) => ({
        id: version.id,
        templateId: version.templateId,
        versionNo: version.versionNo,
        status: version.status,
        schema: this.versionToSchema(version),
        submittedByUserId: version.submittedByUserId,
        publishedByUserId: version.publishedByUserId,
        publishedAt: version.publishedAt,
        stoppedAt: version.stoppedAt,
        revokedAt: version.revokedAt,
        discardedAt: version.discardedAt,
        discardedByUserId: version.discardedByUserId,
        discardReason: version.discardReason,
        changeSummary: version.changeSummary,
        createdAt: version.createdAt,
        updatedAt: version.updatedAt,
        ...actions[index]
        }))
      };
    });
  }

  // ---------------------------------------------------------------------------
  // Business template mutations
  // ---------------------------------------------------------------------------

  async listPublishedClauses(category?: string) {
    const publishedVersions = await this.prisma.standardClauseVersion.findMany({
      where: { status: "published" },
      select: { id: true, clauseId: true, versionNo: true, title: true, content: true },
      orderBy: [{ clauseId: "asc" }, { versionNo: "desc" }]
    });
    const latestVersions = new Map<string, (typeof publishedVersions)[number]>();
    for (const version of publishedVersions) {
      if (!latestVersions.has(version.clauseId)) {
        latestVersions.set(version.clauseId, version);
      }
    }
    const publishedClauseIds = [...latestVersions.keys()];
    if (!publishedClauseIds.length) {
      return [];
    }
    const clauses = await this.prisma.standardClause.findMany({
      where: {
        id: { in: publishedClauseIds },
        ...(category ? { category } : {})
      },
      orderBy: { createdAt: "asc" }
    });
    return clauses.flatMap(
      (clause: { id: string; code: string; name: string; category: string }) => {
        const version = latestVersions.get(clause.id);
        if (!version) return [];
        return {
          standardClauseVersionId: version.id,
          versionId: version.id,
          versionNo: version.versionNo,
          title: version.title,
          content: version.content,
          clauseId: clause.id,
          code: clause.code,
          name: clause.name,
          category: clause.category
        };
      }
    );
  }

  async listClauseHistory(actorUserId: string, category?: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.assertTemplateReadRole(tx, actorUserId);
      const clauses = await tx.standardClause.findMany({
        where: category ? { category } : undefined,
        orderBy: { createdAt: "asc" }
      });
      const versions = clauses.length
        ? await tx.standardClauseVersion.findMany({
            where: { clauseId: { in: clauses.map((clause) => clause.id) } },
            orderBy: [{ clauseId: "asc" }, { versionNo: "desc" }]
          })
        : [];
      const actionByVersion = new Map<string, ReturnType<ContractTemplateService["discardReadModel"]>>();
      for (const version of versions) {
        const reference = await this.standardClauseReference(tx, version.id);
        actionByVersion.set(
          version.id,
          this.discardReadModel(
            version,
            reference ? "该版本已被模板或合同快照引用" : null,
            true
          )
        );
      }
      return clauses.map((clause) => ({
        ...clause,
        versions: versions
          .filter((version) => version.clauseId === clause.id)
          .map((version) => ({ ...version, ...actionByVersion.get(version.id) }))
      }));
    });
  }

  // Retained for PostgreSQL template/scenario lock concurrency dynamic gate.
  async stopVersion(versionId: string, actorUserId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.assertGlobalRole(tx as never, actorUserId, "contract_director");

      const lockedTemplate = await lockBusinessTemplateVersion(tx, versionId);
      const version = lockedTemplate?.version;
      if (!version || !lockedTemplate.template) {
        throw new NotFoundException("未找到业务模板版本，请刷新后重试");
      }
      if (version.status !== "published") {
        throw new BadRequestException("只有已发布的业务模板版本可以停用");
      }
      const activeMapping = await tx.contractScenarioTemplateMapping.findFirst({
        where: { businessTemplateVersionId: version.id, active: true },
        select: { id: true }
      });
      if (activeMapping) {
        throw new BadRequestException("该模板版本仍有启用的业务场景映射，请先停用映射");
      }

      const updated = await tx.contractBusinessTemplateVersion.update({
        where: { id: versionId },
        data: {
          status: "stopped",
          stoppedAt: new Date()
        }
      });

      await this.audit.record(tx as never, {
        actorUserId,
        action: "contract_template.stop_version",
        businessType: "contract_business_template_version",
        businessId: versionId
      });

      return updated;
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted
    });
  }
}
