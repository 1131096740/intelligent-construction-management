import {
  ACTION_REQUIRED_ROLES,
  OWNER_SETTLEMENT_PAYMENT_READ_ROLE_KEYS,
  PAYMENT_PLAN_HEADER_ENTRY_SCENE_KEY,
  PAYMENT_PLAN_LINE_ENTRY_SCENE_KEY,
  PAYMENT_PLAN_PERIOD_TYPE_LABELS,
  PAYMENT_PLAN_PERIOD_TYPES,
  PAYMENT_PLAN_SOURCE_TYPE_LABELS,
  PAYMENT_PLAN_SOURCE_TYPES,
  PAYMENT_PLAN_SUBJECT_TYPE_LABELS,
  PAYMENT_PLAN_SUBJECT_TYPES,
  PROJECT_BASIC_MAINTAINER_ROLES,
  isPaymentPlanEditableStatus
} from "@jiangkong/shared-domain";
import { SETTLEMENT_TEMPLATE_ENTRY_DEFINITION } from "../settlement/settlement-template-entry-definition";
import {
  createBusinessEntryDefinitionRegistry,
  MASTER_DATA_MAINTAINER_ROLES,
  ORGANIZATION_DEPARTMENT_ENTRY_DEFINITION,
  ORGANIZATION_USER_ENTRY_DEFINITION,
  ORGANIZATION_ROLE_ENTRY_DEFINITION,
  ORGANIZATION_ENTRY_MANAGER_ROLE_KEYS,
  OPERATING_TAKEOVER_SCENE_DEFINITIONS,
  PROJECT_OPERATING_TAKEOVER_STATUS_LABELS,
  PROJECT_OPERATING_TAKEOVER_STATUSES,
  type BusinessEntrySceneDefinition,
  type BusinessEntryOperation,
  type RoleKey
} from "@jiangkong/shared-domain";
import {
  createBusinessEntrySceneAccessRegistry,
  type BusinessEntrySceneAccessPolicy
} from "./business-entry-scene-access";

const projectFinanceRoles = ACTION_REQUIRED_ROLES["project.operating_profile.manage"];
const upstreamFundFactRecordRoles = ACTION_REQUIRED_ROLES["project.upstream_fund_fact.record"];
const upstreamFundFactViewRoles = OWNER_SETTLEMENT_PAYMENT_READ_ROLE_KEYS;
const upstreamFundFactPermissions = {
  view: upstreamFundFactViewRoles,
  edit: upstreamFundFactRecordRoles,
  import: upstreamFundFactRecordRoles
} as const;
const projectMaintenanceRoles = MASTER_DATA_MAINTAINER_ROLES;
const organizationRoles = ORGANIZATION_ENTRY_MANAGER_ROLE_KEYS;
const companyRoles = MASTER_DATA_MAINTAINER_ROLES;
const contractTemplateRoles = ["contract_director"] as const;
const businessPartyCreateRoles = ACTION_REQUIRED_ROLES["business_party.create"];
const settlementTemplateRoles = ["contract_director", "super_admin"] as const;
const authenticatedSelf = ["authenticated_self"] as unknown as readonly RoleKey[];
const spotProcurementCreateRoles = ACTION_REQUIRED_ROLES["spot_procurement.create"];
const spotProcurementRequestRoles = ACTION_REQUIRED_ROLES["spot_procurement.create"];
const paymentPlanCreateRoles = ACTION_REQUIRED_ROLES["payment_plan.create"];
const upstreamFundFactTypes = [
  { value: "owner_payment_to_affiliate", label: "业主向施工企业付款" },
  { value: "affiliate_remittance_to_company", label: "施工企业向我方拨款" },
  { value: "owner_payment_to_company", label: "业主向我方总包公司直接付款" },
  { value: "affiliate_deduction", label: "施工企业扣款" },
  { value: "unreconciled_receipt_difference", label: "待核对到账差额" }
] as const;
const upstreamFundBasisTypes = [
  { value: "written", label: "书面依据" },
  { value: "oral", label: "口头通知" }
] as const;
const upstreamFundDeductionCategories = [
  { value: "management_fee", label: "管理费" },
  { value: "tax", label: "税费" },
  { value: "deposit", label: "保证金" },
  { value: "insurance", label: "保险费" },
  { value: "other", label: "其他" }
] as const;

function textField(
  key: string,
  label: string,
  roles: readonly RoleKey[],
  options: Partial<BusinessEntrySceneDefinition["fields"][number]> = {}
) {
  return {
    key,
    label,
    description: `${label}的统一录入元数据。`,
    example: "示例",
    type: "text" as const,
    scope: "header" as const,
    unit: "",
    precision: 0,
    required: false,
    permissions: { view: roles, edit: roles, import: roles },
    display: {
      formHint: `请填写${label}`,
      gridColumn: label,
      mobilePriority: 1,
      readonlyText: `以冻结快照中的${label}为准`
    },
    excel: { column: label, paste: "single" as const, errorLocation: "cell" as const },
    bulk: { enabled: true, maxRows: 100, strategy: "append" as const },
    ...options
  };
}

function globalDefinition(
  key: string,
  entityType: string,
  name: string,
  fields: readonly BusinessEntrySceneDefinition["fields"][number][]
): BusinessEntrySceneDefinition {
  return {
    key,
    entityType,
    name,
    description: `${name}的统一录入场景。`,
    version: 1,
    fields,
    rules: []
  };
}

function existingTargetId(target: Parameters<NonNullable<BusinessEntrySceneAccessPolicy["target"]["resolve"]>>[0]["target"]) {
  return "entityId" in target && typeof target.entityId === "string" ? target.entityId : undefined;
}

const globalTarget = (
  entityType: string,
  resolve: NonNullable<BusinessEntrySceneAccessPolicy["target"]["resolve"]>
) => ({ scope: "global" as const, entityType, resolve });

function editableStatus(operation: BusinessEntryOperation) {
  return operation === "view" || operation === "export" ? undefined : "draft";
}

const resolveUser = async ({ target, prisma }: Parameters<NonNullable<BusinessEntrySceneAccessPolicy["target"]["resolve"]>>[0]) => {
  const id = existingTargetId(target);
  if (!id) return false;
  const user = await prisma.user.findUnique({ where: { id, isActive: true }, select: { id: true } });
  return Boolean(user);
};

const resolveSelf = async ({ target, actorUserId, prisma }: Parameters<NonNullable<BusinessEntrySceneAccessPolicy["target"]["resolve"]>>[0]) => {
  const id = existingTargetId(target);
  if (!id || id !== actorUserId) return false;
  const user = await prisma.user.findUnique({ where: { id, isActive: true }, select: { id: true } });
  return Boolean(user);
};

const resolveDepartment = async ({ target, prisma }: Parameters<NonNullable<BusinessEntrySceneAccessPolicy["target"]["resolve"]>>[0]) => {
  const id = existingTargetId(target);
  if (!id) return false;
  return Boolean(await prisma.department.findUnique({ where: { id, isActive: true }, select: { id: true } }));
};

const resolveCompany = async ({ target, prisma }: Parameters<NonNullable<BusinessEntrySceneAccessPolicy["target"]["resolve"]>>[0]) => {
  const id = existingTargetId(target);
  if (!id) return false;
  return Boolean(await prisma.companyEntity.findUnique({ where: { id, isActive: true }, select: { id: true } }));
};

const resolveParty = async ({ target, prisma }: Parameters<NonNullable<BusinessEntrySceneAccessPolicy["target"]["resolve"]>>[0]) => {
  const id = existingTargetId(target);
  if (!id) return false;
  return Boolean(await prisma.businessParty.findUnique({ where: { id, status: "active" }, select: { id: true } }));
};

const resolveContractBusinessTemplate = async ({ target, operation, prisma }: Parameters<NonNullable<BusinessEntrySceneAccessPolicy["target"]["resolve"]>>[0]) => {
  const id = existingTargetId(target);
  if (!id) return false;
  const status = editableStatus(operation);
  return Boolean(await prisma.contractBusinessTemplate.findUnique({
    where: { id, ...(status ? { status } : {}) },
    select: { id: true }
  }));
};

const resolveLayoutVersion = async ({ target, operation, prisma }: Parameters<NonNullable<BusinessEntrySceneAccessPolicy["target"]["resolve"]>>[0]) => {
  const id = existingTargetId(target);
  if (!id) return false;
  const status = editableStatus(operation);
  return Boolean(await prisma.contractLayoutTemplateVersion.findUnique({
    where: { id, ...(status ? { status } : {}) },
    select: { id: true }
  }));
};

const resolveClauseVersion = async ({ target, operation, prisma }: Parameters<NonNullable<BusinessEntrySceneAccessPolicy["target"]["resolve"]>>[0]) => {
  const id = existingTargetId(target);
  if (!id) return false;
  const status = editableStatus(operation);
  return Boolean(await prisma.standardClauseVersion.findUnique({
    where: { id, ...(status ? { status } : {}) },
    select: { id: true }
  }));
};

const resolveSettlementVersion = async ({ target, operation, prisma }: Parameters<NonNullable<BusinessEntrySceneAccessPolicy["target"]["resolve"]>>[0]) => {
  const id = existingTargetId(target);
  if (!id) return false;
  const status = editableStatus(operation);
  return Boolean(await prisma.settlementTemplateVersion.findUnique({
    where: { id, ...(status ? { status } : {}) },
    select: { id: true }
  }));
};

const projectBaseFields = (entries: Array<[string, string, "text" | "long_text" | "date"]>, roles: readonly RoleKey[]) => entries.map(([key, label, type]) => ({
  key, label, type, description: `请填写${label}`, example: `${label}示例`, scope: "header" as const,
  unit: "", precision: 0, required: true,
  permissions: { view: roles, edit: roles },
  display: { formHint: `请填写${label}`, gridColumn: label, mobilePriority: 1, readonlyText: label },
  excel: { column: label, paste: "single" as const, errorLocation: "cell" as const },
  bulk: { enabled: false, strategy: "replace" as const }
}));

export const PROJECT_CREATE_DEFINITION: BusinessEntrySceneDefinition = {
  key: "project_create", entityType: "project", name: "新建项目", version: 1,
  description: "项目编号和名称，沿用项目创建岗位及原事务。",
  fields: projectBaseFields([["code", "项目编号", "text"], ["name", "项目名称", "text"]], PROJECT_BASIC_MAINTAINER_ROLES), rules: []
};
export const PARTICIPANT_DEACTIVATION_DEFINITION: BusinessEntrySceneDefinition = {
  key: "project_participating_company_deactivate", entityType: "project_participating_company",
  name: "停止新增业务", version: 1, description: "沿用项目参与公司停止规则。",
  fields: projectBaseFields([["endedOn", "停止新增业务日期", "date"], ["changeReason", "停止新增业务原因", "long_text"]], projectMaintenanceRoles), rules: []
};

const remittanceOnly = {
  fieldKey: "factType",
  operator: "eq" as const,
  value: "affiliate_remittance_to_company"
};
const companyReceiptOnly = {
  fieldKey: "factType",
  operator: "in" as const,
  value: ["affiliate_remittance_to_company", "owner_payment_to_company"]
};
const ownerPaymentOnly = {
  fieldKey: "factType",
  operator: "in" as const,
  value: ["owner_payment_to_affiliate", "owner_payment_to_company"]
};

export const PROJECT_UPSTREAM_FUND_FACT_DEFINITION: BusinessEntrySceneDefinition = {
  key: "project_upstream_fund_fact",
  entityType: "project_upstream_fund_fact",
  name: "上游资金事实",
  description: "业主向施工企业付款、业主向我方总包公司直接付款、施工企业向我方拨款、施工企业扣款及待核对到账差额共用的统一填写定义。",
  version: 1,
  fields: [
    textField("factType", "事实类型", upstreamFundFactRecordRoles, {
      permissions: upstreamFundFactPermissions,
      type: "single_select", required: true, options: upstreamFundFactTypes
    }),
    textField("basisType", "依据类型", upstreamFundFactRecordRoles, {
      permissions: upstreamFundFactPermissions,
      type: "single_select", required: true, options: upstreamFundBasisTypes
    }),
    textField("occurredAt", "发生日期", upstreamFundFactRecordRoles, {
      permissions: upstreamFundFactPermissions,
      type: "date", required: true
    }),
    textField("amountYuan", "金额", upstreamFundFactRecordRoles, {
      permissions: upstreamFundFactPermissions,
      type: "money", unit: "元", precision: 2, required: true
    }),
    textField("counterpartyName", "交易对方", upstreamFundFactRecordRoles, {
      permissions: upstreamFundFactPermissions,
      required: true
    }),
    textField("companyEntityId", "收款我方公司", upstreamFundFactRecordRoles, {
      permissions: upstreamFundFactPermissions,
      type: "company", required: true, visibleWhen: companyReceiptOnly
    }),
    textField("affiliateCompanyContractId", "施工企业—我方合同", upstreamFundFactRecordRoles, {
      permissions: upstreamFundFactPermissions,
      type: "contract", required: true, visibleWhen: remittanceOnly
    }),
    textField("affiliateSettlementFactId", "施工企业—我方结算", upstreamFundFactRecordRoles, {
      permissions: upstreamFundFactPermissions,
      type: "settlement", visibleWhen: remittanceOnly
    }),
    textField("invoiceRecordId", "我方开具发票", upstreamFundFactRecordRoles, {
      permissions: upstreamFundFactPermissions,
      type: "invoice", visibleWhen: remittanceOnly
    }),
    textField("upstreamSettlementId", "对应业主结算", upstreamFundFactRecordRoles, {
      permissions: upstreamFundFactPermissions,
      type: "settlement",
      visibleWhen: ownerPaymentOnly
    }),
    textField("deductionCategory", "扣款类型", upstreamFundFactRecordRoles, {
      permissions: upstreamFundFactPermissions,
      type: "single_select",
      required: true,
      options: upstreamFundDeductionCategories,
      visibleWhen: { fieldKey: "factType", operator: "eq", value: "affiliate_deduction" }
    }),
    textField("description", "事实说明", upstreamFundFactRecordRoles, {
      permissions: upstreamFundFactPermissions,
      type: "long_text"
    })
  ],
  rules: []
};

export const resolveSpotProcurementVersion = async ({
  target,
  projectId,
  actorUserId,
  operation,
  prisma
}: Parameters<NonNullable<BusinessEntrySceneAccessPolicy["target"]["resolve"]>>[0]) => {
  const id = existingTargetId(target);
  if (!id || !projectId) return false;
  const version = await prisma.spotProcurementVersion.findUnique({
    where: { id },
    select: { status: true, procurementId: true }
  });
  if (!version) return false;
  const procurement = await prisma.spotProcurement.findUnique({
    where: { id: version.procurementId },
    select: {
      projectId: true,
      currentVersionId: true,
      applicantUserId: true,
      handlerUserId: true,
      status: true
    }
  });
  if (!procurement || procurement.projectId !== projectId) return false;
  const isOwner = [
    procurement.applicantUserId,
    procurement.handlerUserId
  ].includes(actorUserId);
  if (operation === "view" || operation === "export") return isOwner;
  return isOwner &&
    procurement.currentVersionId === id &&
    procurement.status === "draft" &&
    version.status === "draft";
};

export const resolveSpotProcurementLine = async (
  context: Parameters<NonNullable<BusinessEntrySceneAccessPolicy["target"]["resolve"]>>[0]
) => {
  const id = existingTargetId(context.target);
  if (!id) return false;
  const line = await context.prisma.spotProcurementLine.findUnique({
    where: { id },
    select: { versionId: true }
  });
  return Boolean(line && await resolveSpotProcurementVersion({
    ...context,
    target: { entityType: "spot_procurement_version", entityId: line.versionId }
  }));
};

export const resolvePaymentPlan = async ({
  target,
  projectId,
  actorUserId,
  operation,
  prisma
}: Parameters<NonNullable<BusinessEntrySceneAccessPolicy["target"]["resolve"]>>[0]) => {
  const id = existingTargetId(target);
  if (!id || !projectId) return false;
  const plan = await prisma.paymentPlan.findUnique({
    where: { id },
    select: {
      projectId: true,
      createdByUserId: true,
      status: true
    }
  });
  if (!plan || plan.projectId !== projectId) return false;
  if (operation === "view" || operation === "export") return true;
  return plan.createdByUserId === actorUserId && isPaymentPlanEditableStatus(plan.status);
};

export const resolvePaymentPlanItem = async (
  context: Parameters<NonNullable<BusinessEntrySceneAccessPolicy["target"]["resolve"]>>[0]
) => {
  const id = existingTargetId(context.target);
  if (!id) return false;
  const item = await context.prisma.paymentPlanItem.findUnique({
    where: { id },
    select: { paymentPlanId: true }
  });
  return Boolean(
    item &&
      (await resolvePaymentPlan({
        ...context,
        target: { entityType: "payment_plan", entityId: item.paymentPlanId }
      }))
  );
};

export const BUSINESS_ENTRY_SCENE_DEFINITIONS: readonly BusinessEntrySceneDefinition[] = [
  PROJECT_UPSTREAM_FUND_FACT_DEFINITION,
  globalDefinition("project_construction_enterprise", "project", "项目施工企业", [
    textField("businessPartyVersionId", "施工企业", projectMaintenanceRoles, { type: "counterparty", required: true, bulk: { enabled: false, maxRows: 1, strategy: "replace" } }),
    textField("effectiveFrom", "生效日", projectMaintenanceRoles, { type: "date", example: "2026-01-01", required: true, bulk: { enabled: false, maxRows: 1, strategy: "replace" } }),
    textField("changeReason", "绑定依据及原因", projectMaintenanceRoles, { type: "long_text", required: true, bulk: { enabled: false, maxRows: 1, strategy: "replace" } })
  ]),
  globalDefinition("project_self_operated_general_contractor", "project", "我方自营总包公司", [
    textField("companyEntityId", "我方总包公司", projectMaintenanceRoles, { type: "company", required: true, bulk: { enabled: false, maxRows: 1, strategy: "replace" } }),
    textField("effectiveFrom", "生效日", projectMaintenanceRoles, { type: "date", example: "2026-01-01", required: true, bulk: { enabled: false, maxRows: 1, strategy: "replace" } }),
    textField("changeReason", "绑定依据及原因", projectMaintenanceRoles, { type: "long_text", required: true, bulk: { enabled: false, maxRows: 1, strategy: "replace" } })
  ]),
  globalDefinition("project_participating_company_add", "project", "新增参与公司", [
    textField("companyEntityId", "参与公司", projectMaintenanceRoles, { type: "company", required: true, bulk: { enabled: false, maxRows: 1, strategy: "replace" } }),
    textField("effectiveFrom", "生效日", projectMaintenanceRoles, { type: "date", example: "2026-01-01", required: true, bulk: { enabled: false, maxRows: 1, strategy: "replace" } }),
    textField("changeReason", "加入原因", projectMaintenanceRoles, { type: "long_text", required: true, bulk: { enabled: false, maxRows: 1, strategy: "replace" } })
  ]),
  globalDefinition("project_rename", "project", "项目名称", [
    textField("name", "项目名称", PROJECT_BASIC_MAINTAINER_ROLES, {
      required: true,
      bulk: { enabled: false, maxRows: 1, strategy: "replace" }
    })
  ]),
  PROJECT_CREATE_DEFINITION,
  PARTICIPANT_DEACTIVATION_DEFINITION,
  {
    key: "spot_procurement.application",
    entityType: "spot_procurement_version",
    name: "零星材料采购申请",
    description: "零星材料采购申请表头的统一填写与提交快照。",
    version: 1,
    fields: [
      textField("applicationDepartment", "申请部门", spotProcurementCreateRoles, { required: true }),
      textField("applicationName", "申请人", spotProcurementCreateRoles, { required: true }),
      { ...textField("requestedArrivalAt", "要求采购到位日期", spotProcurementCreateRoles, { required: true }), type: "date", unit: "日" },
      textField("reason", "采购原因", spotProcurementCreateRoles, { required: true }),
      { ...textField("note", "采购备注", spotProcurementCreateRoles), type: "long_text" }
    ],
    rules: []
  },
  {
    key: "spot_procurement.application_line",
    entityType: "spot_procurement_line",
    name: "零星材料采购明细",
    description: "零星材料采购明细的统一填写与提交快照。",
    version: 1,
    fields: [
      { ...textField("materialName", "材料名称", spotProcurementCreateRoles, { required: true }), scope: "line" },
      { ...textField("specification", "规格型号", spotProcurementCreateRoles), scope: "line" },
      { ...textField("unit", "单位", spotProcurementCreateRoles, { required: true }), scope: "line" },
      {
        ...textField("quantity", "数量", spotProcurementCreateRoles, { required: true }),
        type: "number",
        scope: "line",
        precision: 2,
        exactDecimalString: {
          sign: "nonnegative",
          minimumExclusive: "0",
          maximumExclusive: "1000000000000000000"
        },
        unit: "",
        excel: { column: "数量", paste: "multi", errorLocation: "cell" }
      },
      { ...textField("note", "明细备注", spotProcurementCreateRoles), type: "long_text", scope: "line" }
    ],
    rules: []
  },
  {
    key: "spot_procurement.request_v2",
    entityType: "spot_procurement_version",
    name: "零星材料采购申请",
    description: "零星材料采购申请表头的统一填写与提交快照。",
    version: 1,
    fields: [
      textField("applicationDepartment", "申请部门", spotProcurementRequestRoles, { required: true }),
      textField("applicationName", "申请人", spotProcurementRequestRoles, { required: true }),
      { ...textField("requestedArrivalAt", "要求采购到位日期", spotProcurementRequestRoles), type: "date", unit: "日" },
      textField("reason", "采购原因", spotProcurementRequestRoles),
      { ...textField("estimatedTotalAmount", "申请预计总金额", spotProcurementRequestRoles), type: "money", precision: 4, exactDecimalString: { sign: "nonnegative", maximumExclusive: "100000000000000000000" } },
      { ...textField("note", "采购备注", spotProcurementRequestRoles), type: "long_text" }
    ],
    rules: []
  },
  {
    key: "spot_procurement.request_line_v2",
    entityType: "spot_procurement_line",
    name: "零星材料采购明细",
    description: "零星材料采购明细的统一填写与提交快照。",
    version: 1,
    fields: [
      { ...textField("materialName", "材料名称", spotProcurementRequestRoles, { required: true }), scope: "line" },
      { ...textField("specification", "规格型号", spotProcurementRequestRoles), scope: "line" },
      { ...textField("unit", "单位", spotProcurementRequestRoles), scope: "line" },
      {
        ...textField("quantity", "数量", spotProcurementRequestRoles),
        type: "number",
        scope: "line",
        precision: 4,
        exactDecimalString: {
          sign: "nonnegative",
          minimumExclusive: "0",
          maximumExclusive: "1000000000000000000"
        },
        unit: "",
        excel: { column: "数量", paste: "multi", errorLocation: "cell" }
      },
      ...["estimatedUnitPrice", "estimatedAmount"].map((key, index) => ({ ...textField(key, index === 0 ? "预计单价" : "预计金额", spotProcurementRequestRoles), type: "money" as const, scope: "line" as const, precision: 4, exactDecimalString: { sign: "nonnegative" as const, maximumExclusive: "100000000000000000000" } })),
      { ...textField("note", "明细备注", spotProcurementRequestRoles), type: "long_text", scope: "line" }
    ],
    rules: []
  },
  {
    key: PAYMENT_PLAN_HEADER_ENTRY_SCENE_KEY,
    entityType: "payment_plan",
    name: "项目资金计划表头",
    description: "项目资金计划表头周期、标题与备注的统一填写与提交快照。",
    version: 1,
    fields: [
      textField("title", "资金计划标题", paymentPlanCreateRoles, { required: true }),
      textField("periodType", "计划周期类型", paymentPlanCreateRoles, {
        type: "single_select",
        required: true,
        options: PAYMENT_PLAN_PERIOD_TYPES.map((value) => ({
          value,
          label: PAYMENT_PLAN_PERIOD_TYPE_LABELS[value]
        }))
      }),
      {
        ...textField("periodStartDate", "周期开始日期", paymentPlanCreateRoles, {
          required: true
        }),
        type: "date",
        unit: "日"
      },
      {
        ...textField("periodEndDate", "周期结束日期", paymentPlanCreateRoles, {
          required: true
        }),
        type: "date",
        unit: "日"
      },
      { ...textField("remark", "计划备注", paymentPlanCreateRoles), type: "long_text" }
    ],
    rules: [
      {
        key: "payment_plan_period_end_after_start",
        kind: "less_than_or_equal",
        leftFieldKey: "periodStartDate",
        rightFieldKey: "periodEndDate",
        message: "周期结束日期不能早于周期开始日期"
      }
    ]
  },
  {
    key: PAYMENT_PLAN_LINE_ENTRY_SCENE_KEY,
    entityType: "payment_plan_item",
    name: "项目资金计划明细",
    description: "项目资金计划表内/表外已签合同付款明细的统一填写与提交快照。",
    version: 1,
    fields: [
      {
        ...textField("paymentSubjectType", "付款板块", paymentPlanCreateRoles, {
          type: "single_select",
          required: true,
          options: PAYMENT_PLAN_SUBJECT_TYPES.map((value) => ({
            value,
            label: PAYMENT_PLAN_SUBJECT_TYPE_LABELS[value]
          }))
        }),
        scope: "line"
      },
      {
        ...textField("sourceType", "付款来源类型", paymentPlanCreateRoles, {
          type: "single_select",
          required: true,
          options: PAYMENT_PLAN_SOURCE_TYPES.map((value) => ({
            value,
            label: PAYMENT_PLAN_SOURCE_TYPE_LABELS[value]
          }))
        }),
        scope: "line"
      },
      {
        ...textField("plannedPayerAccountScopeKey", "拟出款账户", paymentPlanCreateRoles, {
          visibleWhen: {
            fieldKey: "paymentSubjectType",
            operator: "eq",
            value: "our_company"
          }
        }),
        scope: "line"
      },
      {
        ...textField("requestedAmountYuan", "本期拟付金额", paymentPlanCreateRoles, {
          required: true
        }),
        type: "money",
        scope: "line",
        unit: "元",
        precision: 2,
        exactDecimalString: {
          sign: "nonnegative",
          minimumExclusive: "0",
          maximumExclusive: "1000000000000000000"
        },
        excel: { column: "本期拟付金额", paste: "multi", errorLocation: "cell" }
      },
      {
        ...textField("paymentMatter", "付款事由", paymentPlanCreateRoles),
        scope: "line"
      },
      {
        ...textField("amountCalculationExplanation", "金额测算依据", paymentPlanCreateRoles),
        type: "long_text",
        scope: "line"
      },
      {
        ...textField("remark", "明细备注", paymentPlanCreateRoles),
        type: "long_text",
        scope: "line"
      }
    ],
    rules: [
      {
        key: "payment_plan_our_company_requires_payer_account",
        kind: "required_if",
        when: {
          fieldKey: "paymentSubjectType",
          operator: "eq",
          value: "our_company"
        },
        fieldKey: "plannedPayerAccountScopeKey",
        message: "我方公司表内付款明细必须选择拟出款账户"
      }
    ]
  },
  {
    key: "project_operating_profile",
    entityType: "project",
    name: "项目经营档案",
    description: "维护项目经营账生效日、历史接管完成日和受控接管状态。",
    version: 1,
    fields: [
      {
        key: "operatingLedgerEffectiveDate",
        label: "经营账生效日",
        description: "项目经营账开始纳入正式事实的日期。",
        example: "2026-08-16",
        type: "date",
        scope: "header",
        unit: "日",
        precision: 0,
        required: false,
        permissions: { view: projectFinanceRoles, edit: projectFinanceRoles },
        display: {
          formHint: "填写项目经营账开始纳入正式事实的日期",
          gridColumn: "经营账生效日",
          mobilePriority: 1,
          readonlyText: "以项目经营账生效日为准"
        },
        excel: { column: "经营账生效日", paste: "single", errorLocation: "cell" },
        bulk: { enabled: true, maxRows: 1, strategy: "replace" }
      },
      {
        key: "takeoverCompletedDate",
        label: "经营接管完成日",
        description: "历史经营资料完成专业确认的日期。",
        example: "2026-08-16",
        type: "date",
        scope: "header",
        unit: "日",
        precision: 0,
        required: false,
        permissions: { view: projectFinanceRoles, edit: projectFinanceRoles },
        display: {
          formHint: "填写历史经营资料完成专业确认的日期",
          gridColumn: "经营接管完成日",
          mobilePriority: 2,
          readonlyText: "以经营接管完成日冻结快照为准"
        },
        excel: { column: "经营接管完成日", paste: "single", errorLocation: "cell" },
        bulk: { enabled: true, maxRows: 1, strategy: "replace" }
      },
      {
        key: "takeoverStatus",
        label: "经营接管状态",
        description: "项目历史经营资料的受控接管状态。",
        example: "正式使用、历史接管中",
        type: "single_select",
        scope: "header",
        unit: "",
        precision: 0,
        required: true,
        options: PROJECT_OPERATING_TAKEOVER_STATUSES.map((value) => ({
          value,
          label: PROJECT_OPERATING_TAKEOVER_STATUS_LABELS[value]
        })),
        permissions: { view: projectFinanceRoles, edit: projectFinanceRoles },
        display: {
          formHint: "只能选择系统登记的经营接管状态",
          gridColumn: "经营接管状态",
          mobilePriority: 1,
          readonlyText: "提交后按冻结版本展示"
        },
        excel: { column: "经营接管状态", paste: "single", errorLocation: "cell" },
        bulk: { enabled: true, maxRows: 1, strategy: "replace" }
      }
    ],
    rules: [
      {
        key: "takeover_completed_requires_date",
        kind: "required_if",
        when: {
          fieldKey: "takeoverStatus",
          operator: "eq",
          value: "takeover_completed"
        },
        fieldKey: "takeoverCompletedDate",
        message: "接管完成时必须填写经营接管完成日"
      },
      {
        key: "takeover_completed_date_after_effective_date",
        kind: "less_than_or_equal",
        leftFieldKey: "operatingLedgerEffectiveDate",
        rightFieldKey: "takeoverCompletedDate",
        message: "经营接管完成日不能早于经营账生效日"
      }
    ]
  },
  ...OPERATING_TAKEOVER_SCENE_DEFINITIONS,
  ORGANIZATION_DEPARTMENT_ENTRY_DEFINITION,
  ORGANIZATION_USER_ENTRY_DEFINITION,
  ORGANIZATION_ROLE_ENTRY_DEFINITION,
  globalDefinition("company_entity", "company_entity", "我方公司主体", [
    textField("name", "公司名称", companyRoles),
    textField("unifiedSocialCreditCode", "统一社会信用代码", companyRoles),
    textField("registeredAddress", "注册地址", companyRoles)
  ]),
  globalDefinition("business_party", "business_party", "合作单位", [
    textField("name", "单位名称", businessPartyCreateRoles),
    textField("unifiedSocialCreditCode", "统一社会信用代码", businessPartyCreateRoles)
  ]),
  globalDefinition("contract_business_template", "contract_business_template", "合同业务模板", [
    textField("code", "模板编码", contractTemplateRoles),
    textField("businessCode", "业务编码", contractTemplateRoles),
    textField("name", "模板名称", contractTemplateRoles),
    textField("contractTypeKey", "合同类型", contractTemplateRoles),
    textField("changeSummary", "变更摘要", contractTemplateRoles)
  ]),
  globalDefinition("contract_layout_template_version", "contract_layout_template_version", "合同版式模板版本", [
    textField("name", "版式名称", contractTemplateRoles),
    textField("contractTypeKey", "合同类型", contractTemplateRoles)
  ]),
  globalDefinition("standard_clause_version", "standard_clause_version", "标准条款版本", [
    textField("code", "条款编码", contractTemplateRoles),
    textField("category", "条款分类", contractTemplateRoles),
    textField("name", "条款名称", contractTemplateRoles),
    textField("title", "条款标题", contractTemplateRoles)
  ]),
  SETTLEMENT_TEMPLATE_ENTRY_DEFINITION,
  {
    ...globalDefinition("user_self_profile", "user_self_profile", "本人资料", [
      textField("name", "姓名", authenticatedSelf),
      textField("phone", "手机号", authenticatedSelf)
    ]),
    description: "仅允许已认证本人维护姓名和手机号；当前密码由最终提交控件专用校验。"
  }
];

export const BUSINESS_ENTRY_DEFINITION_REGISTRY = createBusinessEntryDefinitionRegistry(
  BUSINESS_ENTRY_SCENE_DEFINITIONS
);

export const BUSINESS_ENTRY_SCENE_ACCESS_POLICIES: readonly BusinessEntrySceneAccessPolicy[] =
  Object.freeze([
    {
      sceneKey: "project_upstream_fund_fact",
      target: { scope: "project", entityType: "project_upstream_fund_fact" },
      permission: {
        kind: "business_action",
        action: "project.upstream_fund_fact.record",
        roleScope: "project"
      }
    },
    {
      sceneKey: "project_construction_enterprise",
      target: { scope: "project", entityType: "project" },
      permission: { kind: "business_action", action: "project.master_data.manage", roleScope: "effective" }
    },
    {
      sceneKey: "project_self_operated_general_contractor",
      target: { scope: "project", entityType: "project" },
      permission: { kind: "business_action", action: "project.master_data.manage", roleScope: "effective" }
    },
    {
      sceneKey: "project_participating_company_add",
      target: { scope: "project", entityType: "project" },
      permission: { kind: "business_action", action: "project.master_data.manage", roleScope: "effective" }
    },
    {
      sceneKey: "project_rename",
      target: { scope: "project", entityType: "project" },
      permission: { kind: "role_keys", roleKeys: PROJECT_BASIC_MAINTAINER_ROLES, roleScope: "effective" }
    },
    {
      sceneKey: "project_create",
      target: { scope: "project", entityType: "project" },
      permission: { kind: "role_keys", roleKeys: PROJECT_BASIC_MAINTAINER_ROLES, roleScope: "effective" }
    },
    {
      sceneKey: "project_participating_company_deactivate",
      target: { scope: "project", entityType: "project_participating_company" },
      permission: { kind: "business_action", action: "project.master_data.manage", roleScope: "effective" }
    },
    {
      sceneKey: "spot_procurement.application",
      target: {
        scope: "project",
        entityType: "spot_procurement_version",
        resolve: resolveSpotProcurementVersion
      },
      permission: {
        kind: "business_action",
        action: "spot_procurement.create",
        roleScope: "project"
      }
    },
    {
      sceneKey: "spot_procurement.application_line",
      target: {
        scope: "project",
        entityType: "spot_procurement_line",
        resolve: resolveSpotProcurementLine
      },
      permission: {
        kind: "business_action",
        action: "spot_procurement.create",
        roleScope: "project"
      }
    },
    {
      sceneKey: "spot_procurement.request_v2",
      target: {
        scope: "project",
        entityType: "spot_procurement_version",
        resolve: resolveSpotProcurementVersion
      },
      permission: {
        kind: "business_action",
        action: "spot_procurement.create",
        roleScope: "effective"
      }
    },
    {
      sceneKey: "spot_procurement.request_line_v2",
      target: {
        scope: "project",
        entityType: "spot_procurement_line",
        resolve: resolveSpotProcurementLine
      },
      permission: {
        kind: "business_action",
        action: "spot_procurement.create",
        roleScope: "effective"
      }
    },
    {
      sceneKey: PAYMENT_PLAN_HEADER_ENTRY_SCENE_KEY,
      target: {
        scope: "project",
        entityType: "payment_plan",
        resolve: resolvePaymentPlan
      },
      permission: {
        kind: "business_action",
        action: "payment_plan.create",
        roleScope: "effective"
      }
    },
    {
      sceneKey: PAYMENT_PLAN_LINE_ENTRY_SCENE_KEY,
      target: {
        scope: "project",
        entityType: "payment_plan_item",
        resolve: resolvePaymentPlanItem
      },
      permission: {
        kind: "business_action",
        action: "payment_plan.create",
        roleScope: "effective"
      }
    },
    {
      sceneKey: "project_operating_profile",
      target: { scope: "project", entityType: "project" },
      permission: {
        kind: "business_action",
        action: "project.operating_profile.manage",
        roleScope: "effective"
      }
    },
    ...OPERATING_TAKEOVER_SCENE_DEFINITIONS.map((definition) => ({
      sceneKey: definition.key,
      target: { scope: "project" as const, entityType: definition.entityType },
      permission: {
        kind: "business_action" as const,
        action: "operating_takeover.manage" as const,
        roleScope: "effective" as const
      }
    })),
    {
      sceneKey: "department",
      target: globalTarget("department", resolveDepartment),
      permission: { kind: "role_keys", roleKeys: organizationRoles, roleScope: "global" }
    },
    {
      sceneKey: "organization_user",
      target: globalTarget("organization_user", resolveUser),
      permission: { kind: "role_keys", roleKeys: organizationRoles, roleScope: "global" }
    },
    {
      sceneKey: "user_role_assignment_command",
      target: globalTarget("user_role_assignment_command", resolveUser),
      permission: { kind: "role_keys", roleKeys: organizationRoles, roleScope: "global" }
    },
    {
      sceneKey: "company_entity",
      target: globalTarget("company_entity", resolveCompany),
      permission: { kind: "role_keys", roleKeys: companyRoles, roleScope: "global" }
    },
    {
      sceneKey: "business_party",
      target: globalTarget("business_party", resolveParty),
      permission: {
        kind: "business_action",
        action: "business_party.create",
        roleScope: "global"
      }
    },
    {
      sceneKey: "contract_business_template",
      target: globalTarget("contract_business_template", resolveContractBusinessTemplate),
      permission: { kind: "role_keys", roleKeys: contractTemplateRoles, roleScope: "global" }
    },
    {
      sceneKey: "contract_layout_template_version",
      target: globalTarget("contract_layout_template_version", resolveLayoutVersion),
      permission: { kind: "role_keys", roleKeys: contractTemplateRoles, roleScope: "global" }
    },
    {
      sceneKey: "standard_clause_version",
      target: globalTarget("standard_clause_version", resolveClauseVersion),
      permission: { kind: "role_keys", roleKeys: contractTemplateRoles, roleScope: "global" }
    },
    {
      sceneKey: "settlement_template_version",
      target: globalTarget("settlement_template_version", resolveSettlementVersion),
      permission: { kind: "role_keys", roleKeys: settlementTemplateRoles, roleScope: "global" }
    },
    {
      sceneKey: "user_self_profile",
      target: globalTarget("user_self_profile", resolveSelf),
      permission: { kind: "authenticated_self", roleScope: "global" }
    }
  ]);

export const BUSINESS_ENTRY_ACCESS_REGISTRY = createBusinessEntrySceneAccessRegistry(
  BUSINESS_ENTRY_SCENE_DEFINITIONS,
  BUSINESS_ENTRY_SCENE_ACCESS_POLICIES
);
