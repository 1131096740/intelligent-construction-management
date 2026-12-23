import {
  canPerform,
  OPERATING_TAKEOVER_PROFESSIONS,
  type OperatingTakeoverProfession,
  type RoleKey
} from "@jiangkong/shared-domain";
import type { PrismaService } from "../database/prisma.service";
import { dbMoneyToBigInt, formatMoneyCentsAsYuan } from "../money/decimal-money";
import { fingerprint, sceneDefinition } from "../operating-takeover/operating-takeover.utils";
import type { WorkItem, WorkbenchCardTone } from "./me.service";
import type { WorkItemActionGroupKey } from "./work-item-action-group";
import { workItemNoticeAt } from "./work-item-notice-order";

export interface IndependentWorkItemsScope {
  projectId: string;
  roleKeys: readonly RoleKey[];
}

export interface IndependentWorkItemsInput {
  prisma: PrismaService;
  userId: string;
  scopes: readonly IndependentWorkItemsScope[];
  globalRoleKeys: readonly RoleKey[];
  projectNameById: ReadonlyMap<string, string>;
  evaluatedAt: Date;
  mode: "pending" | "started";
}

interface PendingDraftItem {
  item: WorkItem;
  applicantUserId?: string | null;
  fallbackApplicantName?: string;
}

function hasFindMany(prisma: PrismaService, modelName: string): boolean {
  const delegate = (prisma as unknown as Record<string, { findMany?: unknown }>)[modelName];
  return typeof delegate?.findMany === "function";
}

function formatCents(cents: bigint | null | undefined, emptyText = "详见业务详情"): string {
  if (cents === null || cents === undefined) return emptyText;
  return `¥${formatMoneyCentsAsYuan(dbMoneyToBigInt(cents, "金额"))}`;
}

function formatDecimalYuan(
  value: { toFixed?: (digits?: number) => string } | string | number | null | undefined,
  emptyText = "详见业务详情"
): string {
  if (value === null || value === undefined) return emptyText;
  const raw =
    typeof value === "object" && typeof value.toFixed === "function"
      ? value.toFixed(4)
      : String(value);
  const trimmed = raw.replace(/(\.\d*?[1-9])0+$/u, "$1").replace(/\.0+$/u, ".00");
  return `¥${trimmed}`;
}

export function formatStayedDuration(at: Date, now: Date): string {
  const elapsedMs = Math.max(now.getTime() - at.getTime(), 0);
  if (elapsedMs < 60_000) return "刚刚";
  const minutes = Math.floor(elapsedMs / 60_000);
  if (minutes < 60) return `已停留 ${minutes} 分钟`;
  const days = Math.floor(elapsedMs / 86_400_000);
  if (days >= 1) return `已停留 ${days} 天`;
  const hours = Math.floor(elapsedMs / 3_600_000);
  return `已停留 ${hours} 小时`;
}

function projectIdsWithAnyRole(
  scopes: readonly IndependentWorkItemsScope[],
  roles: readonly RoleKey[]
): string[] {
  return scopes
    .filter((scope) => roles.some((role) => scope.roleKeys.includes(role)))
    .map((scope) => scope.projectId);
}

function takeoverRowsSnapshot(
  rows: ReadonlyArray<{ id: string; rowNo?: number; revision: number; valuesSnapshot: unknown }>
): string {
  const ordered = [...rows].sort((left, right) => {
    const rowNoDiff = (left.rowNo ?? 0) - (right.rowNo ?? 0);
    return rowNoDiff !== 0 ? rowNoDiff : left.id.localeCompare(right.id);
  });
  return fingerprint({
    rows: ordered.map((row) => ({
      id: row.id,
      revision: row.revision,
      values: row.valuesSnapshot
    }))
  });
}

function takeoverSnapshotFingerprint(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const fp = (value as Record<string, unknown>).fingerprint;
  return typeof fp === "string" ? fp : undefined;
}

function takeoverRequiredProfessions(
  rows: ReadonlyArray<{ sceneKey: string }> | undefined,
  sceneKeys: unknown
): OperatingTakeoverProfession[] {
  const keys: string[] = [];
  if (Array.isArray(rows) && rows.length > 0) {
    for (const row of rows) {
      if (typeof row.sceneKey === "string") keys.push(row.sceneKey);
    }
  } else if (Array.isArray(sceneKeys) && sceneKeys.length > 0) {
    for (const key of sceneKeys) {
      if (typeof key === "string") keys.push(key);
    }
  }
  if (!keys.length) return [...OPERATING_TAKEOVER_PROFESSIONS];
  const required = new Set<OperatingTakeoverProfession>();
  for (const key of keys) {
    for (const profession of sceneDefinition(key)?.requiredProfessions ?? []) {
      required.add(profession);
    }
  }
  return required.size > 0
    ? OPERATING_TAKEOVER_PROFESSIONS.filter((profession) => required.has(profession))
    : [...OPERATING_TAKEOVER_PROFESSIONS];
}

/**
 * 统一聚合独立复核 / 确认 / 签证 / 签收 / 发布审核待办（及本人发起的进行中独立流程）：
 * - 全部 Prisma Model 访问均带防御性检测，避免局部 mock 测试报错；
 * - 严格遵循岗位作用域、项目可见性、活跃项目与 SoD 规则；
 * - 所有把关类待办统一带 `canHandle: true`、`actionGroup` 与真实 `applicantName`。
 */
export async function independentPendingWorkItems(
  input: IndependentWorkItemsInput
): Promise<WorkItem[]> {
  const { prisma, userId, scopes, globalRoleKeys, projectNameById, evaluatedAt, mode } = input;
  const isSuperAdmin = globalRoleKeys.includes("super_admin");
  const effectiveGlobalRoles = isSuperAdmin
    ? ([] as RoleKey[])
    : globalRoleKeys.filter((role) => role !== "super_admin");
  const hasGlobal = (role: RoleKey) => effectiveGlobalRoles.includes(role);
  const visibleProjectIds = scopes.map((scope) => scope.projectId);
  const visibleProjectSet = new Set(visibleProjectIds);

  const contractDirectorProjects = projectIdsWithAnyRole(scopes, ["contract_director"]);
  const contractUploadProjects = projectIdsWithAnyRole(scopes, [
    "contract_staff",
    "contract_director"
  ]);
  const financeDirectorProjects = projectIdsWithAnyRole(scopes, ["finance_director"]);
  const financeConfirmProjects = projectIdsWithAnyRole(scopes, [
    "finance_director"
  ]);
  const financeDirectorProjectSet = new Set(financeDirectorProjects);
  const contractDirectorProjectSet = new Set(contractDirectorProjects);
  const budgetStaffProjects = projectIdsWithAnyRole(scopes, ["contract_director"]);
  const projectManagerProjects = projectIdsWithAnyRole(scopes, ["project_manager"]);
  const disputeAttestProjects = projectIdsWithAnyRole(scopes, [
    "project_manager",
    "contract_director"
  ]);
  const materialDirectorProjects = projectIdsWithAnyRole(scopes, ["material_director"]);
  const leaderProjects = projectIdsWithAnyRole(scopes, ["chairman", "general_manager"]);
  const operatingTakeoverConfirmProjects = projectIdsWithAnyRole(scopes, [
    "contract_director",
    "finance_director"
  ]);

  const drafts: PendingDraftItem[] = [];
  const pushItem = (
    item: Omit<WorkItem, "stayedText" | "canHandle" | "tone"> & {
      stayedAt: Date;
      actionGroup: WorkItemActionGroupKey;
      tone?: WorkbenchCardTone;
    },
    applicantUserId?: string | null,
    fallbackApplicantName = "经办人"
  ) => {
    const { stayedAt, tone, ...rest } = item;
    drafts.push({
      applicantUserId,
      fallbackApplicantName,
      item: {
        ...rest,
        submittedAt: rest.submittedAt ?? stayedAt.toISOString(),
        [workItemNoticeAt]: stayedAt,
        stayedText: formatStayedDuration(stayedAt, evaluatedAt),
        tone: tone ?? (mode === "started" ? "primary" : "warning"),
        canHandle: mode === "pending"
      }
    });
  };

  const projectName = (projectId: string | null | undefined, fallback = "公司日常") =>
    projectId ? (projectNameById.get(projectId) ?? "所属项目") : fallback;

  const collectors: Array<() => Promise<void>> = [
    // 1. SignedContractSettlement (state: "pending_review", reviewer: contract_director)
    async () => {
      if (!hasFindMany(prisma, "signedContractSettlement")) return;
      if (mode === "pending" && !contractDirectorProjects.length) return;
      if (mode === "started" && !visibleProjectIds.length) return;
      const rows = await prisma.signedContractSettlement.findMany({
        where:
          mode === "pending"
            ? { projectId: { in: contractDirectorProjects }, state: "pending_review" }
            : { projectId: { in: visibleProjectIds }, ownerUserId: userId, state: "pending_review" },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          projectId: true,
          contractId: true,
          ownerUserId: true,
          number: true,
          amountYuan: true,
          state: true,
          submittedAt: true,
          updatedAt: true
        }
      });
      for (const row of rows) {
        if (row.state !== "pending_review") continue;
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}signed-contract-settlement:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "signed_contract_settlement",
            businessId: row.id,
            businessCode: row.number || "已签结算登记",
            businessStatus: row.state,
            title: `已签合同结算复核${row.number ? `（${row.number}）` : ""}`,
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: formatDecimalYuan(row.amountYuan),
            currentNode: "合同主管复核已签结算",
            nextAction: mode === "started" ? "等待合同主管复核" : "核对已签结算并确认或退回",
            targetPath: `/结算工作台/已签登记?projectId=${encodeURIComponent(row.projectId)}&contractId=${encodeURIComponent(row.contractId)}`,
            stayedAt: row.submittedAt ?? row.updatedAt
          },
          row.ownerUserId
        );
      }
    },

    // 2. ContractSignedChange (status: "pending_review", reviewer: contract_director)
    async () => {
      if (!hasFindMany(prisma, "contractSignedChange")) return;
      if (mode === "pending" && !contractDirectorProjects.length) return;
      const rows = await prisma.contractSignedChange.findMany({
        where:
          mode === "pending"
            ? {
                status: "pending_review",
                contract: { projectId: { in: contractDirectorProjects }, voidedAt: null }
              }
            : { status: "pending_review", submittedByUserId: userId },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          contractId: true,
          sequenceNo: true,
          status: true,
          summary: true,
          amountDeltaYuan: true,
          submittedByUserId: true,
          createdAt: true,
          contract: {
            select: { id: true, projectId: true, code: true, temporaryCode: true, name: true, voidedAt: true }
          }
        }
      });
      for (const row of rows) {
        if (row.status !== "pending_review" || !row.contract || row.contract.voidedAt) continue;
        if (mode === "pending" && !contractDirectorProjectSet.has(row.contract.projectId)) continue;
        const code = row.contract.code ?? row.contract.temporaryCode ?? row.contract.id;
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}contract-signed-change:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "contract_signed_change",
            businessId: row.id,
            businessCode: code,
            businessStatus: row.status,
            title: `已签补充协议复核：${row.contract.name}`,
            projectId: row.contract.projectId,
            projectName: projectName(row.contract.projectId),
            amountText: formatDecimalYuan(row.amountDeltaYuan),
            currentNode: "合同主管复核补充协议",
            nextAction: mode === "started" ? "等待合同主管复核" : "核对补充协议原件并确认",
            targetPath: `/合同管理/${encodeURIComponent(code)}`,
            stayedAt: row.createdAt
          },
          row.submittedByUserId
        );
      }
    },

    // 3. ExternalContractApplication post-approval (seal / upload / archive confirm)
    async () => {
      if (!hasFindMany(prisma, "externalContractApplication")) return;
      const canSeal = canPerform("contract.seal", effectiveGlobalRoles);
      if (mode === "pending" && !canSeal && !contractUploadProjects.length && !contractDirectorProjects.length) {
        return;
      }
      if (!visibleProjectIds.length) return;
      const statuses: string[] =
        mode === "started"
          ? ["approved_pending_seal", "seal_approved_pending_archive", "pending_archive_confirm"]
          : [
              ...(canSeal ? ["approved_pending_seal"] : []),
              ...(contractUploadProjects.length ? ["seal_approved_pending_archive"] : []),
              ...(contractDirectorProjects.length ? ["pending_archive_confirm"] : [])
            ];
      if (!statuses.length) return;
      const rows = await prisma.externalContractApplication.findMany({
        where:
          mode === "started"
            ? { projectId: { in: visibleProjectIds }, applicantUserId: userId, status: { in: statuses } }
            : { projectId: { in: visibleProjectIds }, status: { in: statuses } },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          projectId: true,
          applicationCode: true,
          applicationType: true,
          contractName: true,
          amountCents: true,
          status: true,
          applicantUserId: true,
          updatedAt: true
        }
      });
      const uploadSet = new Set(contractUploadProjects);
      for (const row of rows) {
        if (!visibleProjectSet.has(row.projectId)) continue;
        const typeLabel = row.applicationType === "outside" ? "表外合同" : "对上合同";
        if (row.status === "approved_pending_seal") {
          if (mode === "pending" && !canSeal) continue;
          pushItem(
            {
              id: `${mode === "started" ? "started:" : ""}external-contract-seal:${row.id}`,
              type: "archive",
              actionGroup: "approval",
              businessType: "external_contract_application",
              businessId: row.id,
              businessCode: row.applicationCode,
              businessStatus: row.status,
              title: `${typeLabel}用章确认：${row.contractName}`,
              projectId: row.projectId,
              projectName: projectName(row.projectId),
              amountText: formatCents(row.amountCents, "无固定总价"),
              currentNode: "综合部主管确认用章",
              nextAction: mode === "started" ? "等待综合部主管确认用章" : "核对审批并确认我方用章完成",
              targetPath: `/合同工作台/表外对上/${encodeURIComponent(row.id)}`,
              stayedAt: row.updatedAt
            },
            row.applicantUserId
          );
        } else if (row.status === "seal_approved_pending_archive") {
          if (mode === "pending" && !uploadSet.has(row.projectId)) continue;
          pushItem(
            {
              id: `${mode === "started" ? "started:" : ""}external-contract-archive-upload:${row.id}`,
              type: "archive",
              actionGroup: "supplement",
              businessType: "external_contract_application",
              businessId: row.id,
              businessCode: row.applicationCode,
              businessStatus: row.status,
              title: `${typeLabel}上传签章归档件：${row.contractName}`,
              projectId: row.projectId,
              projectName: projectName(row.projectId),
              amountText: formatCents(row.amountCents, "无固定总价"),
              currentNode: "上传双方签章归档原件",
              nextAction: mode === "started" ? "等待上传双方签章原件" : "上传双方签章原件并提交归档确认",
              targetPath: `/合同工作台/表外对上/${encodeURIComponent(row.id)}`,
              tone: "primary",
              stayedAt: row.updatedAt
            },
            row.applicantUserId
          );
        } else if (row.status === "pending_archive_confirm") {
          if (mode === "pending" && !contractDirectorProjectSet.has(row.projectId)) continue;
          pushItem(
            {
              id: `${mode === "started" ? "started:" : ""}external-contract-archive-confirm:${row.id}`,
              type: "archive",
              actionGroup: "review",
              businessType: "external_contract_application",
              businessId: row.id,
              businessCode: row.applicationCode,
              businessStatus: row.status,
              title: `${typeLabel}归档确认：${row.contractName}`,
              projectId: row.projectId,
              projectName: projectName(row.projectId),
              amountText: formatCents(row.amountCents, "无固定总价"),
              currentNode: "合同主管确认归档生效",
              nextAction: mode === "started" ? "等待合同主管确认归档" : "核对双方签章原件并确认归档生效",
              targetPath: `/合同工作台/表外对上/${encodeURIComponent(row.id)}`,
              stayedAt: row.updatedAt
            },
            row.applicantUserId
          );
        }
      }
    },

    // 4. EmployeeRegistration (pending -> global comprehensive_director; chairman_review -> global chairman)
    async () => {
      if (mode !== "pending" || !hasFindMany(prisma, "employeeRegistration")) return;
      const statuses: string[] = [];
      if (hasGlobal("comprehensive_director")) statuses.push("pending");
      if (hasGlobal("chairman")) statuses.push("chairman_review");
      if (!statuses.length) return;
      const rows = await prisma.employeeRegistration.findMany({
        where: { status: { in: statuses } },
        orderBy: { createdAt: "desc" },
        select: { id: true, name: true, phone: true, status: true, createdAt: true, updatedAt: true }
      });
      for (const row of rows) {
        if (!statuses.includes(row.status)) continue;
        const isChairman = row.status === "chairman_review";
        pushItem(
          {
            id: `employee-registration:${row.id}`,
            type: "approval",
            actionGroup: "approval",
            businessType: "employee_registration",
            businessId: row.id,
            businessCode: row.phone || "入职申请",
            businessStatus: row.status,
            title: `员工入职审核：${row.name || "待入职人员"}`,
            projectName: "组织与人事",
            amountText: "—",
            currentNode: isChairman ? "董事长复核入职" : "综合部主管入职初审",
            nextAction: isChairman ? "复核入职岗位并批准或退回" : "审核入职资料并批准或转交董事长",
            targetPath: "/员工管理",
            stayedAt: row.updatedAt ?? row.createdAt
          },
          null,
          row.name || "待入职人员"
        );
      }
    },

    // 5. PaymentExecutionCorrection (pending_confirm -> global finance_director)
    async () => {
      if (!hasFindMany(prisma, "paymentExecutionCorrection")) return;
      if (mode === "pending" && !hasGlobal("finance_director")) return;
      const rows = await prisma.paymentExecutionCorrection.findMany({
        where:
          mode === "pending"
            ? { status: "pending_confirm" }
            : { status: "pending_confirm", requestedByUserId: userId },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          paymentRequestId: true,
          projectId: true,
          status: true,
          correctionReason: true,
          correctedAmountCents: true,
          requestedByUserId: true,
          createdAt: true,
          updatedAt: true
        }
      });
      const paymentIds = [
        ...new Set(
          rows
            .map((row) => row.paymentRequestId)
            .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        )
      ];
      const paymentRows =
        paymentIds.length && hasFindMany(prisma, "paymentRequest")
          ? await prisma.paymentRequest.findMany({
              where: { id: { in: paymentIds } },
              select: { id: true, code: true }
            })
          : [];
      const paymentCodeById = new Map(paymentRows.map((p) => [p.id, p.code]));
      for (const row of rows) {
        if (row.status !== "pending_confirm") continue;
        const paymentId = typeof row.paymentRequestId === "string" && row.paymentRequestId.trim() ? row.paymentRequestId.trim() : "";
        const paymentCode = paymentId ? paymentCodeById.get(paymentId) : undefined;
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}payment-execution-correction:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "payment_execution_correction",
            businessId: row.id,
            businessCode: paymentCode || "实付更正",
            businessStatus: row.status,
            title: `实付记录更正确认：${row.correctionReason || "付款实付更正"}`,
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: formatCents(row.correctedAmountCents),
            currentNode: "财务主管确认实付更正",
            nextAction: mode === "started" ? "等待财务主管复核更正" : "核对更正金额与凭证并确认或驳回",
            targetPath: paymentId
              ? `/付款管理/${encodeURIComponent(paymentId)}?tab=execution&correctionId=${encodeURIComponent(row.id)}`
              : "/更正中心",
            stayedAt: row.updatedAt ?? row.createdAt
          },
          row.requestedByUserId
        );
      }
    },

    // 6. PublicCashHandover (unreceipted current handover -> target toCustodianId with global comprehensive_director)
    async () => {
      if (!hasFindMany(prisma, "publicCashHandover")) return;
      if (mode === "pending" && !hasGlobal("comprehensive_director")) return;
      const rows = await prisma.publicCashHandover.findMany({
        where:
          mode === "pending"
            ? { toCustodianId: userId, receipt: null }
            : { startedByUserId: userId, receipt: null },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          fromCustodianId: true,
          toCustodianId: true,
          startedByUserId: true,
          startedRevision: true,
          deliveredYuan: true,
          evidenceReference: true,
          createdAt: true,
          receipt: { select: { handoverId: true } },
          account: { select: { writeRevision: true, publicCashCustody: { select: { currentCustodianId: true } } } }
        }
      });
      for (const row of rows) {
        if (row.receipt) continue;
        if (
          typeof row.account?.writeRevision === "number" &&
          typeof row.startedRevision === "number" &&
          row.account.writeRevision > row.startedRevision
        ) {
          continue;
        }
        const currentCustodianId = row.account?.publicCashCustody?.currentCustodianId;
        if (currentCustodianId && currentCustodianId !== row.fromCustodianId) continue;
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}public-cash-handover:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "public_cash_handover",
            businessId: row.id,
            businessCode: row.evidenceReference || "公共现金交接",
            businessStatus: "pending_receipt",
            title: "公共现金保管交接实点确认",
            projectName: "公共现金",
            amountText: formatDecimalYuan(row.deliveredYuan),
            currentNode: "新保管人实点确认",
            nextAction: mode === "started" ? "等待新保管人实点确认" : "清点交接现金并确认接管",
            targetPath: "/资金账户",
            stayedAt: row.createdAt
          },
          row.startedByUserId
        );
      }
    },

    // 7. OperatingCostAttributionConfirmation (pending_review -> finance_director)
    async () => {
      if (!hasFindMany(prisma, "operatingCostAttributionConfirmation")) return;
      if (mode === "pending" && !financeDirectorProjects.length) return;
      if (mode === "started" && !visibleProjectIds.length) return;
      const rows = await prisma.operatingCostAttributionConfirmation.findMany({
        where:
          mode === "pending"
            ? { projectId: { in: financeDirectorProjects }, status: "pending_review" }
            : { projectId: { in: visibleProjectIds }, requestedByUserId: userId, status: "pending_review" },
        orderBy: { requestedAt: "desc" },
        select: {
          id: true,
          projectId: true,
          companyNameSnapshot: true,
          attributedAmountCents: true,
          reason: true,
          status: true,
          requestedByUserId: true,
          requestedAt: true
        }
      });
      for (const row of rows) {
        if (row.status !== "pending_review") continue;
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}operating-cost-attribution:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "operating_cost_attribution_confirmation",
            businessId: row.id,
            businessCode: row.companyNameSnapshot || "成本归属确认",
            businessStatus: row.status,
            title: `公共现金成本归属确认：${row.companyNameSnapshot || row.reason}`,
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: formatCents(row.attributedAmountCents),
            currentNode: "财务主管复核成本归属",
            nextAction: mode === "started" ? "等待财务主管复核" : "核对成本归属公司并确认",
            targetPath: `/项目经营?projectId=${encodeURIComponent(row.projectId)}`,
            stayedAt: row.requestedAt
          },
          row.requestedByUserId
        );
      }
    },

    // 8. FundMovement (submitted -> global finance_director, SoD: not creator or submitter)
    async () => {
      if (!hasFindMany(prisma, "fundMovement")) return;
      if (mode === "pending" && !hasGlobal("finance_director")) return;
      const rows = await prisma.fundMovement.findMany({
        where:
          mode === "pending"
            ? { status: "submitted" }
            : {
                status: "submitted",
                OR: [{ createdByUserId: userId }, { submittedByUserId: userId }]
              },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          kind: true,
          status: true,
          sourceProjectId: true,
          paymentAmountCents: true,
          createdByUserId: true,
          submittedByUserId: true,
          submittedAt: true,
          updatedAt: true
        }
      });
      for (const row of rows) {
        if (row.status !== "submitted") continue;
        if (
          mode === "pending" &&
          (row.createdByUserId === userId || row.submittedByUserId === userId)
        ) {
          continue;
        }
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}fund-movement:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "fund_movement",
            businessId: row.id,
            businessCode: row.kind || "资金移动",
            businessStatus: row.status,
            title: "资金移动复核确认",
            projectId: row.sourceProjectId,
            projectName: projectName(row.sourceProjectId, "公司资金"),
            amountText: formatCents(row.paymentAmountCents),
            currentNode: "财务主管确认资金移动",
            nextAction: mode === "started" ? "等待财务主管确认" : "核对资金移动明细并确认",
            targetPath: "/资金移动工作台",
            stayedAt: row.submittedAt ?? row.updatedAt
          },
          row.submittedByUserId ?? row.createdByUserId
        );
      }
    },

    // 9a. ProjectUpstreamFundFact (incl. oral -> finance_director & entryKind=correction -> finance_director)
    async () => {
      if (!hasFindMany(prisma, "projectUpstreamFundFact")) return;
      if (mode === "pending" && !financeConfirmProjects.length) return;
      if (mode === "started" && !visibleProjectIds.length) return;
      const rows = await prisma.projectUpstreamFundFact.findMany({
        where:
          mode === "pending"
            ? {
                projectId: { in: financeConfirmProjects },
                status: "pending_confirm",
                factType: { not: "unreconciled_receipt_difference" }
              }
            : {
                projectId: { in: visibleProjectIds },
                recordedByUserId: userId,
                status: "pending_confirm",
                factType: { not: "unreconciled_receipt_difference" }
              },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          projectId: true,
          factType: true,
          entryKind: true,
          basisType: true,
          counterpartyName: true,
          amountCents: true,
          recordedByUserId: true,
          status: true,
          createdAt: true,
          updatedAt: true
        }
      });
      for (const row of rows) {
        if (row.status !== "pending_confirm" || row.entryKind === "reversal") continue;
        const isCorrection = row.entryKind === "correction";
        const requiresDirector = isCorrection || row.basisType === "oral";
        if (mode === "pending" && requiresDirector && !financeDirectorProjectSet.has(row.projectId)) {
          continue;
        }
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}${isCorrection ? "project-construction-payment-correction:upstream:" : "project-upstream-fund-fact:"}${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: isCorrection
              ? "project_construction_payment_correction"
              : "project_upstream_fund_fact",
            businessId: row.id,
            businessCode: row.counterpartyName || "上游资金记录",
            businessStatus: row.status,
            title: isCorrection
              ? `施工企业资金更正确认：${row.counterpartyName}`
              : `上游资金信息确认：${row.counterpartyName}`,
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: formatCents(row.amountCents),
            currentNode: requiresDirector ? "财务主管确认" : "财务确认",
            nextAction: mode === "started" ? "等待财务确认" : "核对资金依据并确认",
            targetPath: `/项目经营?projectId=${encodeURIComponent(row.projectId)}`,
            stayedAt: row.updatedAt ?? row.createdAt
          },
          row.recordedByUserId
        );
      }
    },

    // 9b. ProjectAffiliateContractFact (pending_confirm -> contract_director)
    async () => {
      if (!hasFindMany(prisma, "projectAffiliateContractFact")) return;
      if (mode === "pending" && !contractDirectorProjects.length) return;
      if (mode === "started" && !visibleProjectIds.length) return;
      const rows = await prisma.projectAffiliateContractFact.findMany({
        where:
          mode === "pending"
            ? { projectId: { in: contractDirectorProjects }, status: "pending_confirm" }
            : { projectId: { in: visibleProjectIds }, recordedByUserId: userId, status: "pending_confirm" },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          projectId: true,
          externalContractReference: true,
          counterpartyName: true,
          amountCents: true,
          recordedByUserId: true,
          status: true,
          createdAt: true,
          updatedAt: true
        }
      });
      for (const row of rows) {
        if (row.status !== "pending_confirm") continue;
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}project-affiliate-contract-fact:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "project_affiliate_contract_fact",
            businessId: row.id,
            businessCode: row.externalContractReference || "表外合同记录",
            businessStatus: row.status,
            title: `施工企业合同信息确认：${row.counterpartyName}`,
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: formatCents(row.amountCents, "无固定总价"),
            currentNode: "合同主管确认",
            nextAction: mode === "started" ? "等待合同主管确认" : "核对合同信息依据并确认",
            targetPath: `/项目经营?projectId=${encodeURIComponent(row.projectId)}&tab=affiliate-business`,
            stayedAt: row.updatedAt ?? row.createdAt
          },
          row.recordedByUserId
        );
      }
    },

    // 9c. ProjectAffiliateSettlementFact (pending_confirm -> budget_staff)
    async () => {
      if (!hasFindMany(prisma, "projectAffiliateSettlementFact")) return;
      if (mode === "pending" && !budgetStaffProjects.length) return;
      if (mode === "started" && !visibleProjectIds.length) return;
      const rows = await prisma.projectAffiliateSettlementFact.findMany({
        where:
          mode === "pending"
            ? { projectId: { in: budgetStaffProjects }, status: "pending_confirm" }
            : { projectId: { in: visibleProjectIds }, recordedByUserId: userId, status: "pending_confirm" },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          projectId: true,
          periodLabel: true,
          counterpartyName: true,
          amountCents: true,
          recordedByUserId: true,
          status: true,
          createdAt: true,
          updatedAt: true
        }
      });
      for (const row of rows) {
        if (row.status !== "pending_confirm") continue;
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}project-affiliate-settlement-fact:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "project_affiliate_settlement_fact",
            businessId: row.id,
            businessCode: row.periodLabel || "表外结算记录",
            businessStatus: row.status,
            title: `施工企业结算信息确认：${row.counterpartyName}`,
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: formatCents(row.amountCents),
            currentNode: "合同主管确认",
            nextAction: mode === "started" ? "等待合同主管确认" : "核对结算信息依据并确认",
            targetPath: `/项目经营?projectId=${encodeURIComponent(row.projectId)}&tab=affiliate-business`,
            stayedAt: row.updatedAt ?? row.createdAt
          },
          row.recordedByUserId
        );
      }
    },

    // 9d. ProjectAffiliatePaymentFact (incl. oral -> finance_director & entryKind=correction -> finance_director)
    async () => {
      if (!hasFindMany(prisma, "projectAffiliatePaymentFact")) return;
      if (mode === "pending" && !financeConfirmProjects.length) return;
      if (mode === "started" && !visibleProjectIds.length) return;
      const rows = await prisma.projectAffiliatePaymentFact.findMany({
        where:
          mode === "pending"
            ? { projectId: { in: financeConfirmProjects }, status: "pending_confirm" }
            : { projectId: { in: visibleProjectIds }, recordedByUserId: userId, status: "pending_confirm" },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          projectId: true,
          entryKind: true,
          basisType: true,
          counterpartyName: true,
          externalPaymentReference: true,
          amountCents: true,
          recordedByUserId: true,
          status: true,
          createdAt: true,
          updatedAt: true
        }
      });
      for (const row of rows) {
        if (row.status !== "pending_confirm" || row.entryKind === "reversal") continue;
        const isCorrection = row.entryKind === "correction";
        const requiresDirector = isCorrection || row.basisType === "oral";
        if (mode === "pending" && requiresDirector && !financeDirectorProjectSet.has(row.projectId)) {
          continue;
        }
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}${isCorrection ? "project-construction-payment-correction:affiliate:" : "project-affiliate-payment-fact:"}${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: isCorrection
              ? "project_construction_payment_correction"
              : "project_affiliate_payment_fact",
            businessId: row.id,
            businessCode: row.externalPaymentReference || row.counterpartyName || "表外付款记录",
            businessStatus: row.status,
            title: isCorrection
              ? `施工企业付款更正确认：${row.counterpartyName}`
              : `施工企业付款信息确认：${row.counterpartyName}`,
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: formatCents(row.amountCents),
            currentNode: requiresDirector ? "财务主管确认" : "财务确认",
            nextAction: mode === "started" ? "等待财务确认" : "核对付款信息依据并确认",
            targetPath: `/项目经营?projectId=${encodeURIComponent(row.projectId)}&tab=affiliate-business`,
            stayedAt: row.updatedAt ?? row.createdAt
          },
          row.recordedByUserId
        );
      }
    },

    // 9e. ProjectAffiliateCompanyContract (pending_confirm -> contract_director)
    async () => {
      if (!hasFindMany(prisma, "projectAffiliateCompanyContract")) return;
      if (mode === "pending" && !contractDirectorProjects.length) return;
      if (mode === "started" && !visibleProjectIds.length) return;
      const rows = await prisma.projectAffiliateCompanyContract.findMany({
        where:
          mode === "pending"
            ? { projectId: { in: contractDirectorProjects }, status: "pending_confirm" }
            : { projectId: { in: visibleProjectIds }, recordedByUserId: userId, status: "pending_confirm" },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          projectId: true,
          contractReference: true,
          contractName: true,
          amountCents: true,
          recordedByUserId: true,
          status: true,
          createdAt: true,
          updatedAt: true
        }
      });
      for (const row of rows) {
        if (row.status !== "pending_confirm") continue;
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}project-affiliate-company-contract:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "project_affiliate_company_contract",
            businessId: row.id,
            businessCode: row.contractReference || "挂靠公司合同",
            businessStatus: row.status,
            title: `挂靠公司合同确认：${row.contractName}`,
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: formatCents(row.amountCents, "无固定总价"),
            currentNode: "合同主管确认",
            nextAction: mode === "started" ? "等待合同主管确认" : "核对挂靠公司合同并确认",
            targetPath: `/项目经营?projectId=${encodeURIComponent(row.projectId)}&tab=affiliate-business`,
            stayedAt: row.updatedAt ?? row.createdAt
          },
          row.recordedByUserId
        );
      }
    },

    // 9f. ProjectUpstreamSettlement (pending_confirm -> budget_staff)
    async () => {
      if (!hasFindMany(prisma, "projectUpstreamSettlement")) return;
      if (mode === "pending" && !budgetStaffProjects.length) return;
      if (mode === "started" && !visibleProjectIds.length) return;
      const rows = await prisma.projectUpstreamSettlement.findMany({
        where:
          mode === "pending"
            ? { projectId: { in: budgetStaffProjects }, status: "pending_confirm", voidedAt: null }
            : { projectId: { in: visibleProjectIds }, recordedByUserId: userId, status: "pending_confirm", voidedAt: null },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          projectId: true,
          periodLabel: true,
          approvingPartyName: true,
          approvedAmountCents: true,
          recordedByUserId: true,
          status: true,
          voidedAt: true,
          createdAt: true,
          updatedAt: true
        }
      });
      for (const row of rows) {
        if (row.status !== "pending_confirm" || row.voidedAt) continue;
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}project-upstream-settlement:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "project_upstream_settlement",
            businessId: row.id,
            businessCode: row.periodLabel || "上游结算",
            businessStatus: row.status,
            title: `上游结算确认：${row.approvingPartyName}（${row.periodLabel}）`,
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: formatCents(row.approvedAmountCents),
            currentNode: "合同主管确认",
            nextAction: mode === "started" ? "等待合同主管确认" : "核对上游结算并确认",
            targetPath: `/项目经营?projectId=${encodeURIComponent(row.projectId)}`,
            stayedAt: row.updatedAt ?? row.createdAt
          },
          row.recordedByUserId
        );
      }
    },

    // 9g. ProjectOwnerContract (pending_confirm -> contract_director)
    async () => {
      if (!hasFindMany(prisma, "projectOwnerContract")) return;
      if (mode === "pending" && !contractDirectorProjects.length) return;
      if (mode === "started" && !visibleProjectIds.length) return;
      const rows = await prisma.projectOwnerContract.findMany({
        where:
          mode === "pending"
            ? { projectId: { in: contractDirectorProjects }, status: "pending_confirm", voidedAt: null }
            : { projectId: { in: visibleProjectIds }, recordedByUserId: userId, status: "pending_confirm", voidedAt: null },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          projectId: true,
          contractCode: true,
          contractName: true,
          amountCents: true,
          recordedByUserId: true,
          status: true,
          voidedAt: true,
          createdAt: true,
          updatedAt: true
        }
      });
      for (const row of rows) {
        if (row.status !== "pending_confirm" || row.voidedAt) continue;
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}project-owner-contract:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "project_owner_contract",
            businessId: row.id,
            businessCode: row.contractCode || "业主主合同",
            businessStatus: row.status,
            title: `业主主合同确认：${row.contractName}`,
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: formatCents(row.amountCents, "无固定总价"),
            currentNode: "合同主管确认",
            nextAction: mode === "started" ? "等待合同主管确认" : "核对业主主合同并确认",
            targetPath: `/项目经营?projectId=${encodeURIComponent(row.projectId)}`,
            stayedAt: row.updatedAt ?? row.createdAt
          },
          row.recordedByUserId
        );
      }
    },

    // 9h. ProjectOwnerContractSupplement (pending_confirm -> contract_director)
    async () => {
      if (!hasFindMany(prisma, "projectOwnerContractSupplement")) return;
      if (mode === "pending" && !contractDirectorProjects.length) return;
      if (mode === "started" && !visibleProjectIds.length) return;
      const rows = await prisma.projectOwnerContractSupplement.findMany({
        where:
          mode === "pending"
            ? { projectId: { in: contractDirectorProjects }, status: "pending_confirm", voidedAt: null }
            : { projectId: { in: visibleProjectIds }, recordedByUserId: userId, status: "pending_confirm", voidedAt: null },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          projectId: true,
          supplementCode: true,
          supplementName: true,
          amountDeltaCents: true,
          recordedByUserId: true,
          status: true,
          voidedAt: true,
          createdAt: true,
          updatedAt: true
        }
      });
      for (const row of rows) {
        if (row.status !== "pending_confirm" || row.voidedAt) continue;
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}project-owner-contract-supplement:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "project_owner_contract_supplement",
            businessId: row.id,
            businessCode: row.supplementCode || "业主补充协议",
            businessStatus: row.status,
            title: `业主补充协议确认：${row.supplementName}`,
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: formatCents(row.amountDeltaCents),
            currentNode: "合同主管确认",
            nextAction: mode === "started" ? "等待合同主管确认" : "核对业主补充协议并确认",
            targetPath: `/项目经营?projectId=${encodeURIComponent(row.projectId)}`,
            stayedAt: row.updatedAt ?? row.createdAt
          },
          row.recordedByUserId
        );
      }
    },

    // 10. ProjectNecessaryExpenseReserveEntry (submitted -> project_manager attest; attested -> finance_director confirm)
    async () => {
      if (!hasFindMany(prisma, "projectNecessaryExpenseReserveEntry")) return;
      if (mode === "pending" && !projectManagerProjects.length && !financeDirectorProjects.length) return;
      if (mode === "started" && !visibleProjectIds.length) return;
      const pmSet = new Set(projectManagerProjects);
      const pendingOr: Array<Record<string, unknown>> = [];
      if (projectManagerProjects.length) {
        pendingOr.push({ status: "submitted", reserve: { projectId: { in: projectManagerProjects } } });
      }
      if (financeDirectorProjects.length) {
        pendingOr.push({ status: "attested", reserve: { projectId: { in: financeDirectorProjects } } });
      }
      const rows = await prisma.projectNecessaryExpenseReserveEntry.findMany({
        where:
          mode === "pending"
            ? { OR: pendingOr }
            : {
                status: { in: ["submitted", "attested"] },
                reserve: { projectId: { in: visibleProjectIds } },
                OR: [{ preparedByUserId: userId }, { submittedByUserId: userId }]
              },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          status: true,
          amountCents: true,
          reason: true,
          preparedByUserId: true,
          submittedByUserId: true,
          attestedByUserId: true,
          submittedAt: true,
          attestedAt: true,
          updatedAt: true,
          reserve: { select: { id: true, projectId: true, businessCode: true, title: true } }
        }
      });
      for (const row of rows) {
        if (!row.reserve || !visibleProjectSet.has(row.reserve.projectId)) continue;
        if (row.status !== "submitted" && row.status !== "attested") continue;
        if (mode === "pending") {
          if (row.status === "submitted") {
            if (!pmSet.has(row.reserve.projectId)) continue;
            if (row.preparedByUserId === userId || row.submittedByUserId === userId) continue;
          } else {
            if (!financeDirectorProjectSet.has(row.reserve.projectId)) continue;
            if (
              row.preparedByUserId === userId ||
              row.submittedByUserId === userId ||
              row.attestedByUserId === userId
            ) {
              continue;
            }
          }
        }
        const isAttest = row.status === "submitted";
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}necessary-expense-reserve:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "necessary_expense_reserve",
            businessId: row.id,
            businessCode: row.reserve.businessCode || "必要费用准备",
            businessStatus: row.status,
            title: `必要费用准备${isAttest ? "签证" : "复核确认"}：${row.reserve.title || row.reason}`,
            projectId: row.reserve.projectId,
            projectName: projectName(row.reserve.projectId),
            amountText: formatCents(row.amountCents),
            currentNode: isAttest ? "项目经理签证" : "财务主管确认",
            nextAction: mode === "started" ? "查看必要费用准备进度" : isAttest ? "核对依据并完成签证" : "核对签证并确认入账",
            targetPath: `/必要费用准备?projectId=${encodeURIComponent(row.reserve.projectId)}`,
            stayedAt: (isAttest ? row.submittedAt : row.attestedAt) ?? row.updatedAt
          },
          row.submittedByUserId ?? row.preparedByUserId
        );
      }
    },

    // 11. ProjectFundDisputeEntry (submitted -> project_manager/contract_director attest; attested -> finance_director confirm)
    async () => {
      if (!hasFindMany(prisma, "projectFundDisputeEntry")) return;
      if (mode === "pending" && !disputeAttestProjects.length && !financeDirectorProjects.length) return;
      if (mode === "started" && !visibleProjectIds.length) return;
      const attestSet = new Set(disputeAttestProjects);
      const pendingOr: Array<Record<string, unknown>> = [];
      if (disputeAttestProjects.length) {
        pendingOr.push({ status: "submitted", dispute: { projectId: { in: disputeAttestProjects } } });
      }
      if (financeDirectorProjects.length) {
        pendingOr.push({ status: "attested", dispute: { projectId: { in: financeDirectorProjects } } });
      }
      const rows = await prisma.projectFundDisputeEntry.findMany({
        where:
          mode === "pending"
            ? { OR: pendingOr }
            : {
                status: { in: ["submitted", "attested"] },
                dispute: { projectId: { in: visibleProjectIds } },
                OR: [{ preparedByUserId: userId }, { submittedByUserId: userId }]
              },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          status: true,
          amountCents: true,
          disputeSummary: true,
          preparedByUserId: true,
          submittedByUserId: true,
          attestedByUserId: true,
          submittedAt: true,
          attestedAt: true,
          updatedAt: true,
          dispute: { select: { id: true, projectId: true, businessCode: true, counterpartyNameSnapshot: true } }
        }
      });
      for (const row of rows) {
        if (!row.dispute || !visibleProjectSet.has(row.dispute.projectId)) continue;
        if (row.status !== "submitted" && row.status !== "attested") continue;
        if (mode === "pending") {
          if (row.status === "submitted") {
            if (!attestSet.has(row.dispute.projectId)) continue;
            if (row.preparedByUserId === userId || row.submittedByUserId === userId) continue;
          } else {
            if (!financeDirectorProjectSet.has(row.dispute.projectId)) continue;
            if (
              row.preparedByUserId === userId ||
              row.submittedByUserId === userId ||
              row.attestedByUserId === userId
            ) {
              continue;
            }
          }
        }
        const isAttest = row.status === "submitted";
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}project-fund-dispute:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "project_fund_dispute",
            businessId: row.id,
            businessCode: row.dispute.businessCode || "一般争议资金",
            businessStatus: row.status,
            title: `一般争议资金${isAttest ? "签证" : "复核确认"}：${row.dispute.counterpartyNameSnapshot || row.disputeSummary}`,
            projectId: row.dispute.projectId,
            projectName: projectName(row.dispute.projectId),
            amountText: formatCents(row.amountCents),
            currentNode: isAttest ? "项目经理/合同主管签证" : "财务主管确认",
            nextAction: mode === "started" ? "查看争议资金处理进度" : isAttest ? "核对争议依据并完成签证" : "核对签证并确认争议资金",
            targetPath: `/一般争议资金?projectId=${encodeURIComponent(row.dispute.projectId)}`,
            stayedAt: (isAttest ? row.submittedAt : row.attestedAt) ?? row.updatedAt
          },
          row.submittedByUserId ?? row.preparedByUserId
        );
      }
    },

    // 12. ProjectCloseDecisionSubmission (awaiting chairman/general_manager final profit or distribution confirmation)
    async () => {
      if (!hasFindMany(prisma, "projectCloseDecisionSubmission")) return;
      if (mode === "pending" && !leaderProjects.length) return;
      if (mode === "started" && !visibleProjectIds.length) return;
      const rows = await prisma.projectCloseDecisionSubmission.findMany({
        where:
          mode === "pending"
            ? {
                projectId: { in: leaderProjects },
                nextSubmissions: { none: {} },
                OR: [
                  { decisionKind: "final_profit", profitConfirmation: null },
                  { decisionKind: { in: ["distribution", "profit_distribution"] }, distribution: null }
                ]
              }
            : {
                projectId: { in: visibleProjectIds },
                submittedByUserId: userId,
                nextSubmissions: { none: {} },
                OR: [
                  { decisionKind: "final_profit", profitConfirmation: null },
                  { decisionKind: { in: ["distribution", "profit_distribution"] }, distribution: null }
                ]
              },
        orderBy: { submittedAt: "desc" },
        select: {
          id: true,
          projectId: true,
          decisionKind: true,
          revision: true,
          submittedByUserId: true,
          submittedAt: true,
          profitConfirmation: { select: { id: true } },
          distribution: { select: { id: true } }
        }
      });
      const withdrawnSubmissionIds = new Set<string>();
      if (rows.length && hasFindMany(prisma, "auditLog")) {
        const withdrawLogs = await prisma.auditLog.findMany({
          where: {
            businessType: "project_close_decision_submission",
            action: "project_close.submission.withdraw",
            businessId: { in: rows.map((row) => row.id) }
          },
          select: { businessId: true }
        });
        for (const log of withdrawLogs) {
          if (typeof log.businessId === "string") withdrawnSubmissionIds.add(log.businessId);
        }
      }
      for (const row of rows) {
        if (withdrawnSubmissionIds.has(row.id)) continue;
        const isProfit = row.decisionKind === "final_profit";
        const isDistribution =
          row.decisionKind === "distribution" || row.decisionKind === "profit_distribution";
        if (isProfit && row.profitConfirmation) continue;
        if (isDistribution && row.distribution) continue;
        if (!isProfit && !isDistribution) continue;
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}project-close-decision:${row.id}`,
            type: "approval",
            actionGroup: "approval",
            businessType: "project_close_decision_submission",
            businessId: row.id,
            businessCode: isProfit ? "项目终结利润确认" : "项目利润分配确认",
            businessStatus: "submitted",
            title: isProfit
              ? `项目终结利润审批确认（第 ${row.revision} 版）`
              : `项目利润分配审批确认（第 ${row.revision} 版）`,
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: "详见收口方案",
            currentNode: "董事长/总经理确认",
            nextAction: mode === "started" ? "等待董事长或总经理确认" : "审阅项目收口方案并确认",
            targetPath: `/项目经营?projectId=${encodeURIComponent(row.projectId)}`,
            stayedAt: row.submittedAt
          },
          row.submittedByUserId
        );
      }
    },

    // 13a. ClearingEvent (workflowStatus: "submitted" -> global finance_director)
    async () => {
      if (!hasFindMany(prisma, "clearingEvent")) return;
      if (mode === "pending" && !canPerform("clearing.confirm", effectiveGlobalRoles)) return;
      const rows = await prisma.clearingEvent.findMany({
        where:
          mode === "pending"
            ? { workflowStatus: "submitted" }
            : { workflowStatus: "submitted", createdByUserId: userId },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          kind: true,
          workflowStatus: true,
          currentVersionNo: true,
          createdByUserId: true,
          updatedAt: true,
          clearingCase: { select: { projectId: true, category: true } },
          versions: {
            orderBy: { versionNo: "desc" },
            take: 1,
            select: { versionNo: true, amountCents: true, workflowStatus: true, createdByUserId: true }
          }
        }
      });
      for (const row of rows) {
        if (row.workflowStatus !== "submitted") continue;
        const latestVersion = row.versions?.[0];
        if (latestVersion && latestVersion.workflowStatus !== "submitted") continue;
        if (
          mode === "pending" &&
          (row.createdByUserId === userId || latestVersion?.createdByUserId === userId)
        ) {
          continue;
        }
        const pid = row.clearingCase?.projectId;
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}clearing-event:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "clearing_event",
            businessId: row.id,
            businessCode: row.kind || "清分事件",
            businessStatus: row.workflowStatus,
            title: `清分事件复核确认（v${row.currentVersionNo}）`,
            projectId: pid,
            projectName: projectName(pid, "项目清分"),
            amountText: formatCents(latestVersion?.amountCents),
            currentNode: "财务主管确认清分事件",
            nextAction: mode === "started" ? "等待财务主管确认" : "核对清分依据并确认",
            targetPath: "/清分工作台",
            stayedAt: row.updatedAt
          },
          latestVersion?.createdByUserId ?? row.createdByUserId
        );
      }
    },

    // 13b. AffiliateClearingAuthorityVersion (status: "submitted" -> global finance_director, SoD enforced)
    async () => {
      if (!hasFindMany(prisma, "affiliateClearingAuthorityVersion")) return;
      if (mode === "pending" && !canPerform("clearing.confirm", effectiveGlobalRoles)) return;
      const rows = await prisma.affiliateClearingAuthorityVersion.findMany({
        where:
          mode === "pending"
            ? { status: "submitted" }
            : {
                status: "submitted",
                OR: [{ createdByUserId: userId }, { submittedByUserId: userId }]
              },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          projectId: true,
          protocolNameSnapshot: true,
          protocolReferenceSnapshot: true,
          versionNo: true,
          status: true,
          createdByUserId: true,
          submittedByUserId: true,
          submittedAt: true,
          updatedAt: true
        }
      });
      for (const row of rows) {
        if (row.status !== "submitted") continue;
        if (
          mode === "pending" &&
          (row.createdByUserId === userId || row.submittedByUserId === userId)
        ) {
          continue;
        }
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}affiliate-clearing-authority:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "affiliate_clearing_authority",
            businessId: row.id,
            businessCode: row.protocolReferenceSnapshot || `v${row.versionNo}`,
            businessStatus: row.status,
            title: `清分权威依据确认：${row.protocolNameSnapshot}`,
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: "详见权威依据",
            currentNode: "财务主管确认权威依据",
            nextAction: mode === "started" ? "等待财务主管确认" : "核对权威依据原件并确认",
            targetPath: "/清分工作台",
            stayedAt: row.submittedAt ?? row.updatedAt
          },
          row.submittedByUserId ?? row.createdByUserId
        );
      }
    },

    // 14. ContractTaxFactRevision (pending_finance_review -> finance_director, pending_contract_confirmation -> contract_director)
    async () => {
      if (!hasFindMany(prisma, "contractTaxFactRevision")) return;
      if (mode === "pending" && !financeDirectorProjects.length && !contractDirectorProjects.length) return;
      if (mode === "started" && !visibleProjectIds.length) return;
      const pendingOr: Array<Record<string, unknown>> = [];
      if (financeDirectorProjects.length) {
        pendingOr.push({ projectId: { in: financeDirectorProjects }, status: "pending_finance_review" });
      }
      if (contractDirectorProjects.length) {
        pendingOr.push({ projectId: { in: contractDirectorProjects }, status: "pending_contract_confirmation" });
      }
      const rows = await prisma.contractTaxFactRevision.findMany({
        where:
          mode === "pending"
            ? { OR: pendingOr }
            : {
                projectId: { in: visibleProjectIds },
                status: { in: ["pending_finance_review", "pending_contract_confirmation"] },
                OR: [{ submittedByUserId: userId }, { createdByUserId: userId }]
              },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          projectId: true,
          contractId: true,
          revisionNo: true,
          status: true,
          createdByUserId: true,
          submittedByUserId: true,
          submittedAt: true,
          updatedAt: true
        }
      });
      if (!rows.length) return;
      const contracts = hasFindMany(prisma, "contract")
        ? await prisma.contract.findMany({
            where: { id: { in: [...new Set(rows.map((row) => row.contractId))] } },
            select: { id: true, code: true, temporaryCode: true, name: true }
          })
        : [];
      const contractById = new Map(contracts.map((c) => [c.id, c]));
      for (const row of rows) {
        const isFinance = row.status === "pending_finance_review";
        const isContract = row.status === "pending_contract_confirmation";
        if (!isFinance && !isContract) continue;
        const contract = contractById.get(row.contractId);
        const code = contract?.code ?? contract?.temporaryCode ?? row.contractId;
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}contract-tax-fact-revision:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "contract_tax_fact_revision",
            businessId: row.id,
            businessCode: code,
            businessStatus: row.status,
            title: `合同税务信息复核：${contract?.name ?? code}`,
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: `第 ${row.revisionNo} 次修订`,
            currentNode: isFinance ? "财务主管复核税务信息" : "合同主管确认税务信息",
            nextAction: mode === "started" ? "查看税务信息复核进度" : isFinance ? "核对税率及开票依据并复核" : "核对税务信息并确认生效",
            targetPath: `/合同管理/${encodeURIComponent(code)}`,
            stayedAt: row.submittedAt ?? row.updatedAt
          },
          row.submittedByUserId ?? row.createdByUserId
        );
      }
    },

    // 15a. ContractTakeoverBatch (drafts_generated / under_review -> contract_director)
    async () => {
      if (!hasFindMany(prisma, "contractTakeoverBatch")) return;
      if (mode === "pending" && !contractDirectorProjects.length) return;
      if (mode === "started" && !visibleProjectIds.length) return;
      const rows = await prisma.contractTakeoverBatch.findMany({
        where:
          mode === "pending"
            ? { projectId: { in: contractDirectorProjects }, status: { in: ["drafts_generated", "under_review"] } }
            : {
                projectId: { in: visibleProjectIds },
                createdByUserId: userId,
                status: { in: ["drafts_generated", "under_review"] }
              },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          projectId: true,
          batchNo: true,
          status: true,
          totalRows: true,
          createdByUserId: true,
          updatedAt: true
        }
      });
      for (const row of rows) {
        if (row.status !== "drafts_generated" && row.status !== "under_review") continue;
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}contract-takeover-batch:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "contract_takeover_batch",
            businessId: row.id,
            businessCode: row.batchNo || "接管批次",
            businessStatus: row.status,
            title: `历史合同接管批次验收（${row.batchNo}）`,
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: `共 ${row.totalRows} 条`,
            currentNode: "合同主管批次验收",
            nextAction: mode === "started" ? "等待合同主管验收" : "核对批次结果并完成验收",
            targetPath: "/历史合同接管",
            stayedAt: row.updatedAt
          },
          row.createdByUserId
        );
      }
    },

    // 15b. ContractTakeoverContractFacts & ContractTakeoverFinanceFacts (unconfirmed on active takeovers)
    async () => {
      if (
        !hasFindMany(prisma, "contractTakeover") ||
        (!hasFindMany(prisma, "contractTakeoverContractFacts") &&
          !hasFindMany(prisma, "contractTakeoverFinanceFacts"))
      ) {
        return;
      }
      const eligibleProjects =
        mode === "pending"
          ? [...new Set([...contractDirectorProjects, ...financeDirectorProjects])]
          : visibleProjectIds;
      if (!eligibleProjects.length) return;
      const takeovers = await prisma.contractTakeover.findMany({
        where: { projectId: { in: eligibleProjects }, activatedAt: null },
        orderBy: { updatedAt: "desc" },
        take: 100,
        select: { id: true, projectId: true, contractId: true, createdByUserId: true, updatedAt: true }
      });
      if (!takeovers.length) return;
      const takeoverIds = takeovers.map((t) => t.id);
      const [contractFactsList, financeFactsList, contracts] = await Promise.all([
        hasFindMany(prisma, "contractTakeoverContractFacts")
          ? prisma.contractTakeoverContractFacts.findMany({
              where: { takeoverId: { in: takeoverIds } },
              select: {
                takeoverId: true,
                revision: true,
                financeBasisRevision: true,
                confirmedRevision: true,
                updatedByUserId: true,
                updatedAt: true
              }
            })
          : Promise.resolve([]),
        hasFindMany(prisma, "contractTakeoverFinanceFacts")
          ? prisma.contractTakeoverFinanceFacts.findMany({
              where: { takeoverId: { in: takeoverIds } },
              select: {
                takeoverId: true,
                revision: true,
                basedOnFinanceBasisRevision: true,
                confirmedRevision: true,
                updatedByUserId: true,
                updatedAt: true
              }
            })
          : Promise.resolve([]),
        hasFindMany(prisma, "contract")
          ? prisma.contract.findMany({
              where: { id: { in: [...new Set(takeovers.map((t) => t.contractId))] } },
              select: { id: true, code: true, temporaryCode: true, name: true }
            })
          : Promise.resolve([])
      ]);
      const contractFactsByTakeover = new Map(contractFactsList.map((f) => [f.takeoverId, f]));
      const financeFactsByTakeover = new Map(financeFactsList.map((f) => [f.takeoverId, f]));
      const contractById = new Map(contracts.map((c) => [c.id, c]));

      for (const takeover of takeovers) {
        const contract = contractById.get(takeover.contractId);
        const code = contract?.code ?? contract?.temporaryCode ?? takeover.contractId;
        const cFacts = contractFactsByTakeover.get(takeover.id);
        const fFacts = financeFactsByTakeover.get(takeover.id);

        if (cFacts && cFacts.confirmedRevision === null) {
          const matchesRole = mode === "pending" && contractDirectorProjectSet.has(takeover.projectId);
          const matchesStarted =
            mode === "started" && (cFacts.updatedByUserId === userId || takeover.createdByUserId === userId);
          if (matchesRole || matchesStarted) {
            pushItem(
              {
                id: `${mode === "started" ? "started:" : ""}takeover-contract-facts:${takeover.id}`,
                type: "approval",
                actionGroup: "review",
                businessType: "contract_takeover_contract_facts",
                businessId: takeover.id,
                businessCode: code,
                businessStatus: "pending_confirm",
                title: `历史接管合同侧信息确认：${contract?.name ?? code}`,
                projectId: takeover.projectId,
                projectName: projectName(takeover.projectId),
                amountText: `合同侧 v${cFacts.revision}`,
                currentNode: "合同主管确认合同侧信息",
                nextAction: mode === "started" ? "等待合同主管确认" : "核对合同与结算期初信息并确认",
                targetPath: `/历史合同接管?takeoverId=${encodeURIComponent(takeover.id)}`,
                stayedAt: cFacts.updatedAt ?? takeover.updatedAt
              },
              cFacts.updatedByUserId || takeover.createdByUserId
            );
          }
        }

        if (
          cFacts &&
          fFacts &&
          fFacts.confirmedRevision === null &&
          fFacts.basedOnFinanceBasisRevision === cFacts.financeBasisRevision
        ) {
          const matchesRole = mode === "pending" && financeDirectorProjectSet.has(takeover.projectId);
          const matchesStarted =
            mode === "started" && (fFacts.updatedByUserId === userId || takeover.createdByUserId === userId);
          if (matchesRole || matchesStarted) {
            pushItem(
              {
                id: `${mode === "started" ? "started:" : ""}takeover-finance-facts:${takeover.id}`,
                type: "approval",
                actionGroup: "review",
                businessType: "contract_takeover_finance_facts",
                businessId: takeover.id,
                businessCode: code,
                businessStatus: "pending_confirm",
                title: `历史接管财务侧信息确认：${contract?.name ?? code}`,
                projectId: takeover.projectId,
                projectName: projectName(takeover.projectId),
                amountText: `财务侧 v${fFacts.revision}`,
                currentNode: "财务主管确认财务侧信息",
                nextAction: mode === "started" ? "等待财务主管确认" : "核对历史付款及期初余额并确认",
                targetPath: `/历史合同接管?takeoverId=${encodeURIComponent(takeover.id)}`,
                stayedAt: fFacts.updatedAt ?? takeover.updatedAt
              },
              fFacts.updatedByUserId || takeover.createdByUserId
            );
          }
        }
      }
    },

    // 15c. ContractTakeoverCorrection (status: "submitted")
    async () => {
      if (!hasFindMany(prisma, "contractTakeoverCorrection")) return;
      const eligibleProjects =
        mode === "pending"
          ? [...new Set([...contractDirectorProjects, ...financeDirectorProjects])]
          : visibleProjectIds;
      if (!eligibleProjects.length) return;
      const rows = await prisma.contractTakeoverCorrection.findMany({
        where:
          mode === "pending"
            ? { projectId: { in: eligibleProjects }, status: "submitted" }
            : {
                projectId: { in: eligibleProjects },
                status: "submitted",
                OR: [{ submittedByUserId: userId }, { createdByUserId: userId }]
              },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          projectId: true,
          takeoverId: true,
          correctionType: true,
          correctionScope: true,
          reason: true,
          status: true,
          createdByUserId: true,
          submittedByUserId: true,
          submittedAt: true,
          createdAt: true
        }
      });
      for (const row of rows) {
        if (row.status !== "submitted") continue;
        const isContractSide =
          row.correctionType === "company_entity" || row.correctionScope === "historical_settlement";
        if (mode === "pending") {
          if (isContractSide && !contractDirectorProjectSet.has(row.projectId)) continue;
          if (!isContractSide && !financeDirectorProjectSet.has(row.projectId)) continue;
        }
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}contract-takeover-correction:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "contract_takeover_correction",
            businessId: row.id,
            businessCode: "历史接管更正",
            businessStatus: row.status,
            title: `历史接管更正复核：${row.reason || "期初数据更正"}`,
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: "详见更正对比",
            currentNode: isContractSide ? "合同主管复核接管更正" : "财务主管复核接管更正",
            nextAction: mode === "started" ? "等待主管复核接管更正" : "核对更正前后事实并确认",
            targetPath: `/历史合同接管?takeoverId=${encodeURIComponent(row.takeoverId)}`,
            stayedAt: row.submittedAt ?? row.createdAt
          },
          row.submittedByUserId ?? row.createdByUserId
        );
      }
    },

    // 16a. OperatingTakeoverBatch (status: "under_review" -> contract_director / finance_director)
    async () => {
      if (!hasFindMany(prisma, "operatingTakeoverBatch")) return;
      if (mode === "pending" && !operatingTakeoverConfirmProjects.length) return;
      if (mode === "started" && !visibleProjectIds.length) return;
      const rows = await prisma.operatingTakeoverBatch.findMany({
        where:
          mode === "pending"
            ? { projectId: { in: operatingTakeoverConfirmProjects }, status: "under_review" }
            : { projectId: { in: visibleProjectIds }, createdByUserId: userId, status: "under_review" },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          projectId: true,
          batchNo: true,
          sceneKeys: true,
          status: true,
          revision: true,
          totalRows: true,
          createdByUserId: true,
          updatedAt: true,
          rows: {
            orderBy: [{ rowNo: "asc" }, { id: "asc" }],
            select: {
              id: true,
              rowNo: true,
              sceneKey: true,
              revision: true,
              valuesSnapshot: true
            }
          },
          confirmations: {
            orderBy: { confirmedAt: "desc" },
            select: { profession: true, revision: true, snapshot: true }
          }
        }
      });
      for (const row of rows) {
        if (row.status !== "under_review") continue;
        const batchRows = Array.isArray(row.rows) ? row.rows : undefined;
        const requiredProfessions = takeoverRequiredProfessions(batchRows, row.sceneKeys);
        const currentSnapshot = batchRows ? takeoverRowsSnapshot(batchRows) : null;
        const confirmedProfessions = new Set(
          currentSnapshot
            ? (row.confirmations ?? [])
                .filter((c) => takeoverSnapshotFingerprint(c.snapshot) === currentSnapshot)
                .map((c) => c.profession)
            : []
        );
        const missingProfessions = requiredProfessions.filter(
          (profession) => !confirmedProfessions.has(profession)
        );
        const needsContract = missingProfessions.includes("contract");
        const needsFinance = missingProfessions.includes("finance");
        const readyToActivate = missingProfessions.length === 0;
        if (mode === "pending") {
          if (readyToActivate) {
            const canActivate =
              contractDirectorProjectSet.has(row.projectId) ||
              financeDirectorProjectSet.has(row.projectId);
            if (!canActivate) continue;
          } else {
            const canConfirmContract = needsContract && contractDirectorProjectSet.has(row.projectId);
            const canConfirmFinance = needsFinance && financeDirectorProjectSet.has(row.projectId);
            if (!canConfirmContract && !canConfirmFinance) continue;
          }
        }
        const currentNode = readyToActivate
          ? "待激活历史经营接管批次"
          : needsContract && needsFinance
            ? "合同/财务双专业确认"
            : needsContract
              ? "合同主管专业确认"
              : "财务主管专业确认";
        const nextAction = readyToActivate
          ? mode === "started"
            ? "等待激活历史经营接管批次"
            : requiredProfessions.length > 1
              ? "双专业已确认，去激活批次"
              : "专业确认已完成，去激活批次"
          : mode === "started"
            ? "等待专业复核确认"
            : "核对导入台账并完成专业确认";
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}operating-takeover-batch:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "operating_takeover_batch",
            businessId: row.id,
            businessCode: row.batchNo || "经营接管批次",
            businessStatus: row.status,
            title: `历史经营接管批次复核（${row.batchNo}）`,
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: `共 ${row.totalRows} 条`,
            currentNode,
            nextAction,
            targetPath: `/历史经营接管?projectId=${encodeURIComponent(row.projectId)}&batchId=${encodeURIComponent(row.id)}`,
            stayedAt: row.updatedAt
          },
          row.createdByUserId
        );
      }
    },

    // 16b. CompanyHistoryExpenseBatch (unconfirmed -> global finance_director)
    async () => {
      if (!hasFindMany(prisma, "companyHistoryExpenseBatch")) return;
      if (mode === "pending" && !canPerform("history_expense.confirm", effectiveGlobalRoles)) return;
      const rows = await prisma.companyHistoryExpenseBatch.findMany({
        where:
          mode === "pending"
            ? { activatedAt: null }
            : { activatedAt: null, createdByUserId: userId },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          batchNo: true,
          revision: true,
          confirmedRevision: true,
          activatedAt: true,
          createdByUserId: true,
          createdAt: true,
          company: { select: { name: true } },
          rows: { where: { reviewStatus: "verified" }, take: 1, select: { id: true } }
        }
      });
      const batchLifecycleById = new Map<string, string>();
      if (rows.length && hasFindMany(prisma, "auditLog")) {
        const lifecycleLogs = await prisma.auditLog.findMany({
          where: {
            businessType: "company_history_expense_batch",
            businessId: { in: rows.map((row) => row.id) },
            action: {
              in: [
                "company_history_expense.withdraw",
                "company_history_expense.resubmit",
                "company_history_expense.abandon"
              ]
            }
          },
          orderBy: { createdAt: "desc" },
          select: { businessId: true, action: true, createdAt: true, metadata: true }
        });
        const actionPriority: Record<string, number> = {
          "company_history_expense.withdraw": 1,
          "company_history_expense.resubmit": 2,
          "company_history_expense.abandon": 3
        };
        const readPrevRevision = (metadata: unknown): number => {
          if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return -1;
          const raw = (metadata as Record<string, unknown>).previousRevision;
          if (raw === null || raw === undefined || raw === "") return -1;
          const parsed = Number(raw);
          return Number.isFinite(parsed) ? parsed : -1;
        };
        const sortedLifecycleLogs = [...lifecycleLogs].sort((a, b) => {
          const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
          const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
          if (timeA !== timeB) return timeB - timeA;
          const revDiff = readPrevRevision(b.metadata) - readPrevRevision(a.metadata);
          if (revDiff !== 0) return revDiff;
          return (actionPriority[b.action] ?? 0) - (actionPriority[a.action] ?? 0);
        });
        for (const log of sortedLifecycleLogs) {
          if (typeof log.businessId === "string" && !batchLifecycleById.has(log.businessId)) {
            batchLifecycleById.set(log.businessId, log.action);
          }
        }
      }
      for (const row of rows) {
        if (row.activatedAt) continue;
        if (row.confirmedRevision !== null && row.confirmedRevision >= row.revision) continue;
        const latestLifecycleAction = batchLifecycleById.get(row.id);
        if (
          latestLifecycleAction === "company_history_expense.withdraw" ||
          latestLifecycleAction === "company_history_expense.abandon"
        ) {
          continue;
        }
        if (Array.isArray(row.rows) && row.rows.length === 0) continue;
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}company-history-expense-batch:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "company_history_expense_batch",
            businessId: row.id,
            businessCode: row.batchNo || "历史费用批次",
            businessStatus: "pending_confirm",
            title: `历史费用批次复核确认：${row.company?.name ?? row.batchNo}`,
            projectName: row.company?.name ?? "公司历史费用",
            amountText: "详见核实明细",
            currentNode: "财务主管复核确认",
            nextAction: mode === "started" ? "等待财务主管复核确认" : "复核已核实历史费用并确认",
            targetPath: "/历史费用核实入账",
            stayedAt: row.createdAt
          },
          row.createdByUserId
        );
      }
    },

    // 17a. SpotProcurementReceipt (submitted active legacy receipts -> material_director)
    async () => {
      if (!hasFindMany(prisma, "spotProcurementReceipt")) return;
      if (mode === "pending" && !materialDirectorProjects.length) return;
      if (mode === "started" && !visibleProjectIds.length) return;
      const rows = await prisma.spotProcurementReceipt.findMany({
        where:
          mode === "pending"
            ? { projectId: { in: materialDirectorProjects }, status: "submitted", invalidatedAt: null }
            : {
                projectId: { in: visibleProjectIds },
                status: "submitted",
                invalidatedAt: null,
                OR: [{ submittedByUserId: userId }, { handlerUserId: userId }]
              },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          projectId: true,
          procurementId: true,
          procurementVersionId: true,
          actualCostCents: true,
          status: true,
          handlerUserId: true,
          submittedByUserId: true,
          submittedAt: true,
          updatedAt: true
        }
      });
      if (!rows.length) return;
      const procurements = hasFindMany(prisma, "spotProcurement")
        ? await prisma.spotProcurement.findMany({
            where: { id: { in: [...new Set(rows.map((r) => r.procurementId))] } },
            select: { id: true, code: true, status: true, currentVersionId: true }
          })
        : [];
      const procById = new Map(procurements.map((p) => [p.id, p]));
      for (const row of rows) {
        if (row.status !== "submitted") continue;
        const proc = procById.get(row.procurementId);
        if (proc && (proc.status !== "approved_in_progress" || proc.currentVersionId !== row.procurementVersionId)) {
          continue;
        }
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}spot-procurement-receipt:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "spot_procurement_receipt",
            businessId: row.id,
            businessCode: proc?.code || "零星收货单",
            businessStatus: row.status,
            title: `零星采购收货复核：${proc?.code ?? row.procurementId}`,
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: formatCents(row.actualCostCents),
            currentNode: "物资主管收货复核",
            nextAction: mode === "started" ? "等待物资主管复核" : "核对实收明细与凭证并复核",
            targetPath: `/零星采购/${encodeURIComponent(row.procurementId)}`,
            stayedAt: row.submittedAt ?? row.updatedAt
          },
          row.submittedByUserId ?? row.handlerUserId
        );
      }
    },

    // 17b. SpotProcurementAbnormalTermination (requested -> finance_director)
    async () => {
      if (!hasFindMany(prisma, "spotProcurementAbnormalTermination")) return;
      if (mode === "pending" && !financeDirectorProjects.length) return;
      if (mode === "started" && !visibleProjectIds.length) return;
      const rows = await prisma.spotProcurementAbnormalTermination.findMany({
        where:
          mode === "pending"
            ? { status: "requested" }
            : { status: "requested", requestedByUserId: userId },
        orderBy: { requestedAt: "desc" },
        select: {
          id: true,
          procurementId: true,
          status: true,
          reason: true,
          requestedByUserId: true,
          requestedAt: true
        }
      });
      if (!rows.length) return;
      const procurements = hasFindMany(prisma, "spotProcurement")
        ? await prisma.spotProcurement.findMany({
            where: { id: { in: [...new Set(rows.map((r) => r.procurementId))] } },
            select: { id: true, projectId: true, code: true, status: true }
          })
        : [];
      const procById = new Map(procurements.map((p) => [p.id, p]));
      for (const row of rows) {
        if (row.status !== "requested") continue;
        const proc = procById.get(row.procurementId);
        if (!proc || proc.status !== "approved_in_progress") continue;
        if (mode === "pending" && !financeDirectorProjectSet.has(proc.projectId)) continue;
        if (mode === "started" && !visibleProjectSet.has(proc.projectId)) continue;
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}spot-abnormal-termination:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "spot_procurement_abnormal_termination",
            businessId: row.id,
            businessCode: proc.code || "零采异常终止",
            businessStatus: row.status,
            title: `零星采购异常终止确认：${proc.code}`,
            projectId: proc.projectId,
            projectName: projectName(proc.projectId),
            amountText: "详见终止原因",
            currentNode: "财务主管确认异常终止",
            nextAction: mode === "started" ? "等待财务主管确认" : "核对异常终止原因并确认",
            targetPath: `/零星采购/${encodeURIComponent(proc.id)}`,
            stayedAt: row.requestedAt
          },
          row.requestedByUserId
        );
      }
    },

    // 17c. NoInvoiceConfirmation (pending_review -> finance_director)
    async () => {
      if (!hasFindMany(prisma, "noInvoiceConfirmation")) return;
      if (mode === "pending" && !financeDirectorProjects.length) return;
      if (mode === "started" && !visibleProjectIds.length) return;
      const rows = await prisma.noInvoiceConfirmation.findMany({
        where:
          mode === "pending"
            ? { projectId: { in: financeDirectorProjects }, status: "pending_review" }
            : { projectId: { in: visibleProjectIds }, submittedByUserId: userId, status: "pending_review" },
        orderBy: { submittedAt: "desc" },
        select: {
          id: true,
          projectId: true,
          procurementId: true,
          amountCents: true,
          reason: true,
          status: true,
          submittedByUserId: true,
          submittedAt: true
        }
      });
      for (const row of rows) {
        if (row.status !== "pending_review") continue;
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}no-invoice-confirmation:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "no_invoice_confirmation",
            businessId: row.id,
            businessCode: "无票据确认",
            businessStatus: row.status,
            title: `零星采购无票据确认：${row.reason || "无票说明"}`,
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: formatCents(row.amountCents),
            currentNode: "财务主管复核无票据确认",
            nextAction: mode === "started" ? "等待财务主管复核" : "核对无票据证明并确认",
            targetPath: `/零星采购/${encodeURIComponent(row.procurementId)}`,
            stayedAt: row.submittedAt
          },
          row.submittedByUserId
        );
      }
    },

    // 17d. InvoiceExceptionConfirmation (pending_review -> finance_director)
    async () => {
      if (!hasFindMany(prisma, "invoiceExceptionConfirmation")) return;
      if (mode === "pending" && !financeDirectorProjects.length) return;
      if (mode === "started" && !visibleProjectIds.length) return;
      const rows = await prisma.invoiceExceptionConfirmation.findMany({
        where:
          mode === "pending"
            ? { projectId: { in: financeDirectorProjects }, status: "pending_review" }
            : { projectId: { in: visibleProjectIds }, submittedByUserId: userId, status: "pending_review" },
        orderBy: { submittedAt: "desc" },
        select: {
          id: true,
          projectId: true,
          procurementId: true,
          amountCents: true,
          reason: true,
          status: true,
          submittedByUserId: true,
          submittedAt: true
        }
      });
      for (const row of rows) {
        if (row.status !== "pending_review") continue;
        pushItem(
          {
            id: `${mode === "started" ? "started:" : ""}invoice-exception-confirmation:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "invoice_exception_confirmation",
            businessId: row.id,
            businessCode: "票据例外确认",
            businessStatus: row.status,
            title: `零星采购票据例外确认：${row.reason || "票据例外说明"}`,
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: formatCents(row.amountCents),
            currentNode: "财务主管复核票据例外",
            nextAction: mode === "started" ? "等待财务主管复核" : "核对票据例外说明并确认",
            targetPath: `/零星采购/${encodeURIComponent(row.procurementId)}`,
            stayedAt: row.submittedAt
          },
          row.submittedByUserId
        );
      }
    },

    // 18. 4 Template publication reviews (status: "submitted" -> global contract_director only; super_admin excluded)
    async () => {
      const canReviewContractTemplates = hasGlobal("contract_director");
      const canReviewSettlementTemplates = canReviewContractTemplates;
      if (mode === "pending" && !canReviewContractTemplates && !canReviewSettlementTemplates) return;

      if ((mode === "started" || canReviewContractTemplates) && hasFindMany(prisma, "contractBusinessTemplateVersion")) {
        const rows = await prisma.contractBusinessTemplateVersion.findMany({
          where:
            mode === "pending"
              ? { status: "submitted" }
              : { status: "submitted", submittedByUserId: userId },
          orderBy: { updatedAt: "desc" },
          select: { id: true, templateId: true, versionNo: true, status: true, submittedByUserId: true, updatedAt: true }
        });
        const parents = rows.length && hasFindMany(prisma, "contractBusinessTemplate")
          ? await prisma.contractBusinessTemplate.findMany({
              where: { id: { in: [...new Set(rows.map((r) => r.templateId))] } },
              select: { id: true, code: true, name: true }
            })
          : [];
        const parentById = new Map(parents.map((p) => [p.id, p]));
        for (const row of rows) {
          if (row.status !== "submitted") continue;
          const parent = parentById.get(row.templateId);
          pushItem(
            {
              id: `${mode === "started" ? "started:" : ""}contract-business-template:${row.id}`,
              type: "approval",
              actionGroup: "review",
              businessType: "contract_business_template",
              businessId: row.id,
              businessCode: parent ? `${parent.code} v${row.versionNo}` : `v${row.versionNo}`,
              businessStatus: row.status,
              title: `合同业务模板发布审核：${parent?.name ?? "合同模板"}`,
              projectName: "系统模板",
              amountText: `v${row.versionNo}`,
              currentNode: "合同主管审核发布",
              nextAction: mode === "started" ? "等待合同主管审核发布" : "核对模板字段并发布",
              targetPath: `/合同模板库/${encodeURIComponent(row.templateId)}`,
              stayedAt: row.updatedAt
            },
            row.submittedByUserId
          );
        }
      }

      if ((mode === "started" || canReviewContractTemplates) && hasFindMany(prisma, "contractLayoutTemplateVersion")) {
        const rows = await prisma.contractLayoutTemplateVersion.findMany({
          where:
            mode === "pending"
              ? { status: "submitted" }
              : { status: "submitted", submittedByUserId: userId },
          orderBy: { updatedAt: "desc" },
          select: { id: true, layoutTemplateId: true, versionNo: true, status: true, submittedByUserId: true, updatedAt: true }
        });
        const parents = rows.length && hasFindMany(prisma, "contractLayoutTemplate")
          ? await prisma.contractLayoutTemplate.findMany({
              where: { id: { in: [...new Set(rows.map((r) => r.layoutTemplateId))] } },
              select: { id: true, name: true }
            })
          : [];
        const parentById = new Map(parents.map((p) => [p.id, p]));
        for (const row of rows) {
          if (row.status !== "submitted") continue;
          const parent = parentById.get(row.layoutTemplateId);
          pushItem(
            {
              id: `${mode === "started" ? "started:" : ""}contract-layout-template:${row.id}`,
              type: "approval",
              actionGroup: "review",
              businessType: "contract_layout_template",
              businessId: row.id,
              businessCode: `版式 v${row.versionNo}`,
              businessStatus: row.status,
              title: `合同版式模板发布审核：${parent?.name ?? "版式模板"}`,
              projectName: "系统模板",
              amountText: `v${row.versionNo}`,
              currentNode: "合同主管审核发布",
              nextAction: mode === "started" ? "等待合同主管审核发布" : "核对版式预览并发布",
              targetPath: `/合同模板库/版式/${encodeURIComponent(row.layoutTemplateId)}`,
              stayedAt: row.updatedAt
            },
            row.submittedByUserId
          );
        }
      }

      if ((mode === "started" || canReviewContractTemplates) && hasFindMany(prisma, "standardClauseVersion")) {
        const rows = await prisma.standardClauseVersion.findMany({
          where:
            mode === "pending"
              ? { status: "submitted" }
              : { status: "submitted", submittedByUserId: userId },
          orderBy: { updatedAt: "desc" },
          select: { id: true, clauseId: true, versionNo: true, title: true, status: true, submittedByUserId: true, updatedAt: true }
        });
        const parents = rows.length && hasFindMany(prisma, "standardClause")
          ? await prisma.standardClause.findMany({
              where: { id: { in: [...new Set(rows.map((r) => r.clauseId))] } },
              select: { id: true, code: true, name: true }
            })
          : [];
        const parentById = new Map(parents.map((p) => [p.id, p]));
        for (const row of rows) {
          if (row.status !== "submitted") continue;
          const parent = parentById.get(row.clauseId);
          pushItem(
            {
              id: `${mode === "started" ? "started:" : ""}standard-clause:${row.id}`,
              type: "approval",
              actionGroup: "review",
              businessType: "standard_clause",
              businessId: row.id,
              businessCode: parent ? `${parent.code} v${row.versionNo}` : `v${row.versionNo}`,
              businessStatus: row.status,
              title: `标准条款发布审核：${parent?.name ?? row.title}`,
              projectName: "系统模板",
              amountText: `v${row.versionNo}`,
              currentNode: "合同主管审核发布",
              nextAction: mode === "started" ? "等待合同主管审核发布" : "核对标准条款内容并发布",
              targetPath: "/合同模板库/标准条款",
              stayedAt: row.updatedAt
            },
            row.submittedByUserId
          );
        }
      }

      if ((mode === "started" || canReviewSettlementTemplates) && hasFindMany(prisma, "settlementTemplateVersion")) {
        const rows = await prisma.settlementTemplateVersion.findMany({
          where:
            mode === "pending"
              ? { status: "submitted" }
              : { status: "submitted", submittedByUserId: userId },
          orderBy: { updatedAt: "desc" },
          select: { id: true, settlementTemplateId: true, versionNo: true, status: true, submittedByUserId: true, updatedAt: true }
        });
        const parents = rows.length && hasFindMany(prisma, "settlementTemplate")
          ? await prisma.settlementTemplate.findMany({
              where: { id: { in: [...new Set(rows.map((r) => r.settlementTemplateId))] } },
              select: { id: true, code: true, name: true }
            })
          : [];
        const parentById = new Map(parents.map((p) => [p.id, p]));
        for (const row of rows) {
          if (row.status !== "submitted") continue;
          const parent = parentById.get(row.settlementTemplateId);
          pushItem(
            {
              id: `${mode === "started" ? "started:" : ""}settlement-template:${row.id}`,
              type: "approval",
              actionGroup: "review",
              businessType: "settlement_template",
              businessId: row.id,
              businessCode: parent ? `${parent.code} v${row.versionNo}` : `v${row.versionNo}`,
              businessStatus: row.status,
              title: `结算模板发布审核：${parent?.name ?? "结算模板"}`,
              projectName: "系统模板",
              amountText: `v${row.versionNo}`,
              currentNode: "结算模板审核发布",
              nextAction: mode === "started" ? "等待审核发布" : "核对结算模板配置并发布",
              targetPath: `/结算模板库/${encodeURIComponent(row.settlementTemplateId)}`,
              stayedAt: row.updatedAt
            },
            row.submittedByUserId
          );
        }
      }
    }
  ];

  await Promise.all(collectors.map((run) => run()));

  if (!drafts.length) return [];

  // Single batched applicant user name lookup across all collected items.
  const applicantIds = [
    ...new Set(
      drafts
        .map((entry) => entry.applicantUserId)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    )
  ];
  const userNameById = new Map<string, string>();
  if (applicantIds.length && hasFindMany(prisma, "user")) {
    const users = await prisma.user.findMany({
      where: { id: { in: applicantIds } },
      select: { id: true, name: true }
    });
    for (const user of users) {
      userNameById.set(user.id, user.name);
    }
  }

  return drafts.map(({ item, applicantUserId, fallbackApplicantName }) => {
    const resolvedApplicantName =
      (applicantUserId ? userNameById.get(applicantUserId) : undefined) ??
      fallbackApplicantName ??
      "经办人";
    return {
      ...item,
      applicantName: resolvedApplicantName,
      handlerName: item.handlerName ?? resolvedApplicantName
    };
  });
}
