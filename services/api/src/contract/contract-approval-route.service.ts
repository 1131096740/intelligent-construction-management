import { BadRequestException, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { task12NativeApprovalAssignments } from "../file/task12-native-review-readiness";
import { loadProjectApprovalAssignments } from "../approval/project-approval-assignments";
import type { RoleKey } from "@jiangkong/shared-domain";

export type NewContractTypeKey =
  | "material_purchase"
  | "equipment_rental"
  | "labor_subcontract"
  | "professional_subcontract"
  | "generic_contract";

export interface LockedNewContractRouteInput {
  id: string;
  projectId: string;
  contractTypeKey: string | null;
}

export interface FrozenNewContractApprovalNode {
  name: string;
  mode: "any";
  roleKeys: RoleKey[];
  candidateUserIds: string[];
  candidateUserIdsByRole: Partial<Record<RoleKey, string[]>>;
  roleScopesByRole: Partial<Record<RoleKey, "global" | "project">>;
}

interface RouteNodeDefinition {
  name: string;
  roleKeys: RoleKey[];
  source: "global" | "project" | "unique_project";
  skipIfUnconfigured?: boolean;
}

interface CandidateRow {
  userId: string;
  roleKey: string;
}

interface ProjectRow {
  id: string;
  isActive: boolean;
}

const GLOBAL = (name: string, roleKey: RoleKey): RouteNodeDefinition => ({
  name,
  roleKeys: [roleKey],
  source: "global"
});

const PROJECT = (name: string, roleKey: RoleKey): RouteNodeDefinition => ({
  name,
  roleKeys: [roleKey],
  source: "project"
});

const UNIQUE_PROJECT = (
  name: string,
  roleKey: RoleKey,
  options?: { skipIfUnconfigured?: boolean }
): RouteNodeDefinition => ({
  name,
  roleKeys: [roleKey],
  source: "unique_project",
  ...(options?.skipIfUnconfigured ? { skipIfUnconfigured: true } : {})
});

const OR_GLOBAL = (name: string, ...roleKeys: RoleKey[]): RouteNodeDefinition => ({
  name,
  roleKeys,
  source: "global"
});

const NEW_CONTRACT_ROUTE: Record<NewContractTypeKey, RouteNodeDefinition[]> = {
  material_purchase: [
    PROJECT("项目经理", "project_manager"),
    GLOBAL("物资主管", "material_director"),
    GLOBAL("合同部主管", "contract_director"),
    GLOBAL("财务主管", "finance_director"),
    GLOBAL("副总经理", "deputy_general_manager"),
    OR_GLOBAL("董事长/总经理", "chairman", "general_manager")
  ],
  equipment_rental: [
    PROJECT("项目经理", "project_manager"),
    GLOBAL("物资主管", "material_director"),
    GLOBAL("合同部主管", "contract_director"),
    GLOBAL("财务主管", "finance_director"),
    GLOBAL("副总经理", "deputy_general_manager"),
    OR_GLOBAL("董事长/总经理", "chairman", "general_manager")
  ],
  labor_subcontract: [
    PROJECT("项目经理", "project_manager"),
    UNIQUE_PROJECT("项目技术总工", "engineering_director", { skipIfUnconfigured: true }),
    GLOBAL("合同部主管", "contract_director"),
    GLOBAL("财务主管", "finance_director"),
    GLOBAL("副总经理", "deputy_general_manager"),
    OR_GLOBAL("董事长/总经理", "chairman", "general_manager")
  ],
  professional_subcontract: [
    PROJECT("项目经理", "project_manager"),
    UNIQUE_PROJECT("项目技术总工", "engineering_director", { skipIfUnconfigured: true }),
    GLOBAL("合同部主管", "contract_director"),
    GLOBAL("财务主管", "finance_director"),
    GLOBAL("副总经理", "deputy_general_manager"),
    OR_GLOBAL("董事长/总经理", "chairman", "general_manager")
  ],
  generic_contract: [
    PROJECT("项目经理", "project_manager"),
    GLOBAL("综合部主管", "comprehensive_director"),
    GLOBAL("合同部主管", "contract_director"),
    GLOBAL("财务主管", "finance_director"),
    GLOBAL("副总经理", "deputy_general_manager"),
    OR_GLOBAL("董事长/总经理", "chairman", "general_manager")
  ]
};

const SUPPORTED_CONTRACT_TYPES = new Set<string>(Object.keys(NEW_CONTRACT_ROUTE));
const CONTRACT_CHANGE_ROUTE: RouteNodeDefinition[] = [
  PROJECT("项目经理", "project_manager"),
  GLOBAL("合同部主管", "contract_director"),
  GLOBAL("财务主管", "finance_director"),
  GLOBAL("副总经理", "deputy_general_manager"),
  OR_GLOBAL("董事长/总经理", "chairman", "general_manager")
];

function stableUnique(values: string[]): string[] {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

function frozenRoleScopes(definition: RouteNodeDefinition) {
  const scope = definition.source === "global" ? "global" : "project";
  return Object.fromEntries(definition.roleKeys.map((roleKey) => [roleKey, scope])) as
    Partial<Record<RoleKey, "global" | "project">>;
}

function roleCandidates(
  rows: CandidateRow[],
  roleKey: RoleKey,
  _applicantUserId: string,
  _allowApplicant = false
): string[] {
  void _allowApplicant;
  return stableUnique(
    rows
      .filter((row) =>
        row.roleKey === roleKey
      )
      .map((row) => row.userId)
  );
}

@Injectable()
export class ContractApprovalRouteService {
  async freezeContractChangeRoute(
    tx: Prisma.TransactionClient,
    lockedContract: LockedNewContractRouteInput,
    applicantUserId: string
  ): Promise<FrozenNewContractApprovalNode[]> {
    const projects = await tx.$queryRaw<ProjectRow[]>(Prisma.sql`
      SELECT "id", "isActive" FROM "Project"
      WHERE "id" = ${lockedContract.projectId} FOR UPDATE
    `);
    if (projects.length !== 1 || !projects[0]?.isActive) {
      throw new BadRequestException("合同所属项目不存在或已停用");
    }
    const projectApplicantRoles = await loadProjectApprovalAssignments(tx, lockedContract.projectId, ["contract_staff"], applicantUserId);
    const globalApplicantRoles = await tx.$queryRaw<CandidateRow[]>(Prisma.sql`
      SELECT up."userId", p."key" AS "roleKey"
      FROM "UserPosition" up
      INNER JOIN "Position" p ON p."id" = up."positionId"
      INNER JOIN "User" u ON u."id" = up."userId"
      WHERE up."projectId" IS NULL AND up."userId" = ${applicantUserId}
        AND p."key" IN ('contract_director', 'contract_staff') AND u."isActive" = TRUE
      FOR SHARE OF up, p, u
    `);
    const applicantRoles = [...projectApplicantRoles, ...globalApplicantRoles];
    if (!applicantRoles.some((row) =>
      row.roleKey === "contract_staff" || row.roleKey === "contract_director")) {
      throw new BadRequestException("仅允许该项目合同员、公司合同员或合同部主管发起合同变更");
    }
    const isDirectorApplicant = applicantRoles.some((row) => row.roleKey === "contract_director");
    const projectCandidates = await loadProjectApprovalAssignments(tx, lockedContract.projectId, ["project_manager", "engineering_director"]);
    const globalCandidates = await tx.$queryRaw<CandidateRow[]>(Prisma.sql`
      SELECT up."userId", p."key" AS "roleKey"
      FROM "UserPosition" up
      INNER JOIN "Position" p ON p."id" = up."positionId"
      INNER JOIN "User" u ON u."id" = up."userId"
      WHERE up."projectId" IS NULL AND u."isActive" = TRUE
        AND p."key" IN ('contract_director','finance_director','deputy_general_manager','chairman','general_manager')
      FOR SHARE OF up, p, u
    `);
    return CONTRACT_CHANGE_ROUTE.map((definition) => {
      const sourceRows = definition.source === "global" ? globalCandidates : projectCandidates;
      const candidateUserIdsByRole = Object.fromEntries(definition.roleKeys.map((roleKey) => [
        roleKey,
        roleCandidates(
          sourceRows,
          roleKey,
          applicantUserId,
          isDirectorApplicant && roleKey === "contract_director"
        )
      ])) as Partial<Record<RoleKey, string[]>>;
      const candidateUserIds = stableUnique(definition.roleKeys.flatMap(
        (roleKey) => candidateUserIdsByRole[roleKey] ?? []
      ));
      if (!candidateUserIds.length) {
        throw new BadRequestException(definition.roleKeys.length > 1
          ? "董事长或总经理没有可审批本合同变更的人员，请先完善岗位配置"
          : `${definition.name}没有可审批本合同变更的人员，请先完善岗位配置`);
      }
      return {
        name: definition.name,
        mode: "any" as const,
        roleKeys: [...definition.roleKeys],
        candidateUserIds,
        candidateUserIdsByRole,
        roleScopesByRole: frozenRoleScopes(definition)
      };
    });
  }

  async freezeNewContractRoute(
    tx: Prisma.TransactionClient,
    lockedContract: LockedNewContractRouteInput,
    applicantUserId: string,
    modeOrParallel: boolean | "serial" | "parallel" = false
  ): Promise<FrozenNewContractApprovalNode[]> {
    const versionedMode =
      modeOrParallel === true
        ? "parallel"
        : modeOrParallel === "serial" || modeOrParallel === "parallel"
          ? modeOrParallel
          : null;
    const relaxCandidateConfig = versionedMode !== null;
    const persistedType = lockedContract.contractTypeKey?.trim() ?? "";
    const contractTypeKey =
      persistedType === "other" ||
      persistedType === "general_settlement" ||
      persistedType === "general_direct_payment" ||
      persistedType === "generic"
        ? "generic_contract"
        : persistedType;
    if (!SUPPORTED_CONTRACT_TYPES.has(contractTypeKey)) {
      throw new BadRequestException("合同类型无法匹配审批路线，请先完善合同类型");
    }

    const projects = await tx.$queryRaw<ProjectRow[]>(Prisma.sql`
      SELECT "id", "isActive"
      FROM "Project"
      WHERE "id" = ${lockedContract.projectId}
      FOR UPDATE
    `);
    if (projects.length !== 1 || !projects[0]?.isActive) {
      throw new BadRequestException("合同所属项目不存在或已停用");
    }

    const nativeApplicant = await task12NativeApprovalAssignments(tx, "applicant", lockedContract.projectId, applicantUserId);
    const projectApplicantRoles = nativeApplicant?.project ?? await loadProjectApprovalAssignments(tx, lockedContract.projectId, ["contract_staff"], applicantUserId);
    const globalApplicantRoles = nativeApplicant?.global ?? await tx.$queryRaw<CandidateRow[]>(Prisma.sql`
      SELECT up."userId", p."key" AS "roleKey"
      FROM "UserPosition" up
      INNER JOIN "Position" p ON p."id" = up."positionId"
      INNER JOIN "User" u ON u."id" = up."userId"
      WHERE up."projectId" IS NULL
        AND up."userId" = ${applicantUserId}
        AND p."key" IN ('contract_director', 'contract_staff')
        AND u."isActive" = TRUE
      FOR SHARE OF up, p, u
    `);

    const isContractStaff = [...projectApplicantRoles, ...globalApplicantRoles].some(
      (row) => row.userId === applicantUserId && row.roleKey === "contract_staff"
    );
    const isGlobalContractDirector = globalApplicantRoles.some(
      (row) => row.userId === applicantUserId && row.roleKey === "contract_director"
    );
    if (!isContractStaff && !isGlobalContractDirector) {
      throw new BadRequestException("仅允许该项目合同员、公司合同员或合同部主管发起新合同审批");
    }

    const nativeCandidates = await task12NativeApprovalAssignments(tx, "candidates", lockedContract.projectId, applicantUserId);
    const projectCandidates = nativeCandidates?.project ?? await loadProjectApprovalAssignments(tx, lockedContract.projectId, ["project_manager", "engineering_director"]);
    const globalCandidates = nativeCandidates?.global ?? await tx.$queryRaw<CandidateRow[]>(Prisma.sql`
      SELECT up."userId", p."key" AS "roleKey"
      FROM "UserPosition" up
      INNER JOIN "Position" p ON p."id" = up."positionId"
      INNER JOIN "User" u ON u."id" = up."userId"
      WHERE up."projectId" IS NULL
        AND u."isActive" = TRUE
        AND p."key" IN (
          'contract_director',
          'material_director',
          'comprehensive_director',
          'finance_director',
          'deputy_general_manager',
          'chairman',
          'general_manager'
        )
      FOR SHARE OF up, p, u
    `);

    const route = NEW_CONTRACT_ROUTE[contractTypeKey as NewContractTypeKey];
    return route.flatMap((definition) => {
      const sourceRows = definition.source === "global" ? globalCandidates : projectCandidates;
      if (definition.source === "unique_project") {
        const allActiveCandidates = stableUnique(
          sourceRows
            .filter((row) => row.roleKey === definition.roleKeys[0])
            .map((row) => row.userId)
        );
        if (definition.skipIfUnconfigured && allActiveCandidates.length === 0) {
          return [];
        }
        if (!relaxCandidateConfig && allActiveCandidates.length !== 1) {
          throw new BadRequestException(
            definition.skipIfUnconfigured
              ? "所属项目的项目技术总工配置冲突"
              : "所属项目的项目技术总工配置缺失或冲突"
          );
        }
      }

      const candidateUserIdsByRole = Object.fromEntries(
        definition.roleKeys.map((roleKey) => [
          roleKey,
          roleCandidates(
            sourceRows,
            roleKey,
            applicantUserId,
            isGlobalContractDirector && roleKey === "contract_director"
          )
        ])
      ) as Partial<Record<RoleKey, string[]>>;
      const candidateUserIds = stableUnique(
        definition.roleKeys.flatMap((roleKey) => candidateUserIdsByRole[roleKey] ?? [])
      );

      if (candidateUserIds.length === 0 && !relaxCandidateConfig) {
        if (definition.roleKeys.length > 1) {
          throw new BadRequestException("董事长或总经理没有可审批本合同的人员，请先完善岗位配置");
        }
        throw new BadRequestException(`${definition.name}没有可审批本合同的人员，请先完善岗位配置`);
      }

      return [{
        ...(versionedMode ? { protocolVersion: 1, executionMode: versionedMode, approvedRoleKeys: [] } : {}),
        name: definition.name,
        mode: "any" as const,
        roleKeys: [...definition.roleKeys],
        candidateUserIds,
        candidateUserIdsByRole,
        roleScopesByRole: frozenRoleScopes(definition)
      }];
    });
  }
}
