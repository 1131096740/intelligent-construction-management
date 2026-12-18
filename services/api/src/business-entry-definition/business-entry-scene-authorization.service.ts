import { BadRequestException, ForbiddenException, Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import {
  isBusinessEntryExistingTarget,
  OPERATING_TAKEOVER_SCENE_DEFINITIONS,
  PAYMENT_PLAN_HEADER_ENTRY_SCENE_KEY,
  PAYMENT_PLAN_LINE_ENTRY_SCENE_KEY,
  type BusinessEntryOperation,
  type BusinessEntrySceneDefinition,
  type BusinessEntrySubmissionTarget
} from "@jiangkong/shared-domain";
import { BusinessPartyService } from "../business-party/business-party.service";
import { CompanyEntityAccess } from "../company-entity/company-entity-access";
import { ContractTemplateService } from "../contract-template/contract-template.service";
import { LayoutTemplateService } from "../contract-template/layout-template.service";
import { OrganizationRoleService } from "../organization/organization-role.service";
import { OrganizationService } from "../organization/organization.service";
import { ProjectOperatingProfileService } from "../project/project-operating-profile.service";
import { ProjectService } from "../project/project.service";
import { SettlementTemplateService } from "../settlement/settlement-template.service";
import { PrismaService } from "../database/prisma.service";
import { OperatingTakeoverEntryAccessService } from "../operating-takeover/operating-takeover-entry-access.service";
import type { BusinessEntryTargetScope } from "./business-entry-scene-access";
import {
  BUSINESS_ENTRY_SCENE_DEFINITIONS,
  resolvePaymentPlan,
  resolvePaymentPlanItem,
  resolveSpotProcurementLine,
  resolveSpotProcurementVersion
} from "./business-entry-definition.scene-registry";

export interface BusinessEntrySceneAuthorizationContext {
  sceneKey: string;
  actorUserId: string;
  projectId?: string;
  operation: BusinessEntryOperation;
  scope: BusinessEntryTargetScope;
  target: BusinessEntrySubmissionTarget;
  values: Record<string, unknown>;
  tx?: Prisma.TransactionClient;
}

export interface BusinessEntryDomainAuthorizationRegistration {
  readonly sceneKey: string;
  readonly resolve: (context: BusinessEntrySceneAuthorizationContext) => Promise<unknown>;
}

export class BusinessEntryDomainAuthorizationRegistry {
  private readonly resolvers: ReadonlyMap<
    string,
    BusinessEntryDomainAuthorizationRegistration["resolve"]
  >;

  constructor(
    definitions: readonly BusinessEntrySceneDefinition[],
    registrations: readonly BusinessEntryDomainAuthorizationRegistration[]
  ) {
    const definitionKeys = new Set(definitions.map((definition) => definition.key));
    const resolverByScene = new Map<
      string,
      BusinessEntryDomainAuthorizationRegistration["resolve"]
    >();
    for (const registration of registrations) {
      if (!definitionKeys.has(registration.sceneKey)) {
        throw new Error(`领域授权解析器引用未注册场景：${registration.sceneKey}`);
      }
      if (resolverByScene.has(registration.sceneKey)) {
        throw new Error(`领域授权解析器重复注册：${registration.sceneKey}`);
      }
      if (typeof registration.resolve !== "function") {
        throw new Error(`业务场景缺少领域授权解析器：${registration.sceneKey}`);
      }
      resolverByScene.set(registration.sceneKey, registration.resolve);
    }
    for (const definition of definitions) {
      if (!resolverByScene.has(definition.key)) {
        throw new Error(`业务场景缺少领域授权解析器：${definition.key}`);
      }
    }
    this.resolvers = resolverByScene;
  }

  get(sceneKey: string) {
    const resolver = this.resolvers.get(sceneKey);
    if (!resolver) throw new BadRequestException("业务场景未登记领域授权器");
    return resolver;
  }
}

@Injectable()
export class BusinessEntrySceneAuthorizationService {
  private readonly registry: BusinessEntryDomainAuthorizationRegistry;

  constructor(
    organization: OrganizationService,
    organizationRoles: OrganizationRoleService,
    companyEntities: CompanyEntityAccess,
    businessParties: BusinessPartyService,
    contractTemplates: ContractTemplateService,
    layouts: LayoutTemplateService,
    settlementTemplates: SettlementTemplateService,
    projectOperatingProfiles: ProjectOperatingProfileService,
    projects: ProjectService,
    prisma: PrismaService,
    operatingTakeoverEntries: OperatingTakeoverEntryAccessService
  ) {
    this.registry = new BusinessEntryDomainAuthorizationRegistry(
      BUSINESS_ENTRY_SCENE_DEFINITIONS,
      [
        {
          sceneKey: "project_construction_enterprise",
          resolve: (context) => {
            if (context.scope !== "project" || !context.projectId || this.targetId(context) !== context.projectId) {
              throw new BadRequestException("施工企业设置目标与当前项目不一致");
            }
            return projectOperatingProfiles.assertCanMaintainBusinessEntry(context.projectId, context.actorUserId, context.tx);
          }
        },
        {
          sceneKey: "project_self_operated_general_contractor",
          resolve: (context) => {
            if (context.scope !== "project" || !context.projectId || this.targetId(context) !== context.projectId) {
              throw new BadRequestException("自营总包设置目标与当前项目不一致");
            }
            return projectOperatingProfiles.assertCanMaintainBusinessEntry(context.projectId, context.actorUserId, context.tx);
          }
        },
        {
          sceneKey: "project_participating_company_add",
          resolve: (context) => {
            if (context.scope !== "project" || !context.projectId || this.targetId(context) !== context.projectId) {
              throw new BadRequestException("新增参与公司目标与当前项目不一致");
            }
            return projectOperatingProfiles.assertCanMaintainBusinessEntry(context.projectId, context.actorUserId, context.tx);
          }
        },
        {
          sceneKey: "project_rename",
          resolve: (context) => {
            if (context.scope !== "project" || !context.projectId || this.targetId(context) !== context.projectId) {
              throw new BadRequestException("项目名称目标与当前项目不一致");
            }
            return projects.assertCanRenameBusinessEntry(context.projectId, context.actorUserId, context.tx);
          }
        },
        {
          sceneKey: "project_create",
          resolve: (context) => {
            if (context.scope !== "project" || !context.projectId || this.targetId(context) !== context.projectId) {
              throw new BadRequestException("项目创建历史目标与当前项目不一致");
            }
            return projects.assertCanRenameBusinessEntry(context.projectId, context.actorUserId, context.tx);
          }
        },
        {
          sceneKey: "project_participating_company_deactivate",
          resolve: (context) => {
            const participantId = this.targetId(context);
            if (context.scope !== "project" || !context.projectId || !participantId) throw new BadRequestException("请选择项目参与公司");
            return projectOperatingProfiles.assertCanDeactivateBusinessEntry(context.projectId, participantId, context.actorUserId, context.tx);
          }
        },
        {
          sceneKey: "project_operating_profile",
          resolve: (context) => {
            if (context.scope !== "project" || !context.projectId || this.targetId(context) !== context.projectId) {
              throw new BadRequestException("项目经营档案目标与当前项目不一致");
            }
            return projectOperatingProfiles.assertCanMaintainOperatingProfileEntry(context.projectId, context.actorUserId, context.tx);
          }
        },
        {
          sceneKey: "project_upstream_fund_fact",
          resolve: (context) => {
            if (context.scope !== "project" || !context.projectId || this.targetId(context) !== context.projectId) {
              throw new BadRequestException("上游资金事实目标与当前项目不一致");
            }
            return projects.assertCanRecordUpstreamFundBusinessEntry(
              context.projectId,
              context.actorUserId,
              context.tx
            );
          }
        },
        {
          sceneKey: "spot_procurement.application",
          resolve: async (context) => {
            if (!await resolveSpotProcurementVersion({
              target: context.target,
              projectId: context.projectId,
              actorUserId: context.actorUserId,
              operation: context.operation,
              scene: context.sceneKey,
              scope: context.scope,
              prisma: context.tx ?? prisma
            })) throw new ForbiddenException("当前零采申请不允许执行该操作");
          }
        },
        {
          sceneKey: "spot_procurement.application_line",
          resolve: async (context) => {
            if (!await resolveSpotProcurementLine({
              target: context.target,
              projectId: context.projectId,
              actorUserId: context.actorUserId,
              operation: context.operation,
              scene: context.sceneKey,
              scope: context.scope,
              prisma: context.tx ?? prisma
            })) throw new ForbiddenException("当前零采明细不允许执行该操作");
          }
        },
        {
          sceneKey: "spot_procurement.request_v2",
          resolve: async (context) => {
            if (!await resolveSpotProcurementVersion({
              target: context.target,
              projectId: context.projectId,
              actorUserId: context.actorUserId,
              operation: context.operation,
              scene: context.sceneKey,
              scope: context.scope,
              prisma: context.tx ?? prisma
            })) throw new ForbiddenException("当前零采申请不允许执行该操作");
          }
        },
        {
          sceneKey: "spot_procurement.request_line_v2",
          resolve: async (context) => {
            if (!await resolveSpotProcurementLine({
              target: context.target,
              projectId: context.projectId,
              actorUserId: context.actorUserId,
              operation: context.operation,
              scene: context.sceneKey,
              scope: context.scope,
              prisma: context.tx ?? prisma
            })) throw new ForbiddenException("当前零采明细不允许执行该操作");
          }
        },
        {
          sceneKey: PAYMENT_PLAN_HEADER_ENTRY_SCENE_KEY,
          resolve: async (context) => {
            if (!await resolvePaymentPlan({
              target: context.target,
              projectId: context.projectId,
              actorUserId: context.actorUserId,
              operation: context.operation,
              scene: context.sceneKey,
              scope: context.scope,
              prisma: context.tx ?? prisma
            })) throw new ForbiddenException("当前项目资金计划表不允许执行该操作");
          }
        },
        {
          sceneKey: PAYMENT_PLAN_LINE_ENTRY_SCENE_KEY,
          resolve: async (context) => {
            if (!await resolvePaymentPlanItem({
              target: context.target,
              projectId: context.projectId,
              actorUserId: context.actorUserId,
              operation: context.operation,
              scene: context.sceneKey,
              scope: context.scope,
              prisma: context.tx ?? prisma
            })) throw new ForbiddenException("当前项目资金计划明细不允许执行该操作");
          }
        },
        ...OPERATING_TAKEOVER_SCENE_DEFINITIONS.map((definition) => ({
          sceneKey: definition.key,
          resolve: (context: BusinessEntrySceneAuthorizationContext) => operatingTakeoverEntries.assertAuthorized(context)
        })),
        {
          sceneKey: "department",
          resolve: (context) => organization.assertCanMaintainBusinessEntryOrganization(
            context.actorUserId,
            "department",
            this.targetId(context),
            context.values
          )
        },
        {
          sceneKey: "organization_user",
          resolve: (context) => organization.assertCanMaintainBusinessEntryOrganization(
            context.actorUserId,
            "organization_user",
            this.targetId(context),
            context.values
          )
        },
        {
          sceneKey: "user_role_assignment_command",
          resolve: async (context) => {
            const targetId = this.targetId(context);
            if (!targetId) {
              throw new BadRequestException("岗位命令必须绑定已存在的目标用户");
            }
            await organizationRoles.assertCanMaintainBusinessEntryRole(
              context.actorUserId,
              targetId,
              context.values
            );
          }
        },
        {
          sceneKey: "company_entity",
          resolve: (context) => companyEntities.assertCanMaintain(
            context.actorUserId,
            context.tx
          )
        },
        {
          sceneKey: "business_party",
          resolve: (context) => businessParties.assertCanMaintainBusinessEntry(
            context.actorUserId
          )
        },
        {
          sceneKey: "contract_business_template",
          resolve: (context) => contractTemplates.assertCanMaintainBusinessEntry(
            context.actorUserId
          )
        },
        {
          sceneKey: "standard_clause_version",
          resolve: (context) => contractTemplates.assertCanMaintainBusinessEntry(
            context.actorUserId
          )
        },
        {
          sceneKey: "contract_layout_template_version",
          resolve: (context) => layouts.assertCanMaintainBusinessEntry(
            context.actorUserId
          )
        },
        {
          sceneKey: "settlement_template_version",
          resolve: (context) => settlementTemplates.assertCanMaintainBusinessEntry(
            context.actorUserId
          )
        },
        {
          sceneKey: "user_self_profile",
          resolve: async (context) => {
            const targetId = this.targetId(context);
            if (!targetId || targetId !== context.actorUserId) {
              throw new ForbiddenException("本人资料只能由已认证本人提交");
            }
          }
        }
      ]
    );
  }

  async assertAuthorized(context: BusinessEntrySceneAuthorizationContext) {
    await this.registry.get(context.sceneKey)(context);
  }

  private targetId(context: BusinessEntrySceneAuthorizationContext) {
    return isBusinessEntryExistingTarget(context.target)
      ? context.target.entityId
      : undefined;
  }
}
