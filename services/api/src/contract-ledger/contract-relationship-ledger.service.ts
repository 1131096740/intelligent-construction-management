import { isBridgedChangeSupplementCarrier } from "../contract/contract-supplement-convergence";
import { isHistoricalUpwardDraft } from "../contract-takeover/historical-upward-authority";
import { historicalAdvancePaymentBasis } from "../payment/contract-takeover-balance";
import { fundBalanceWitnessBinding, signFundBalanceWitness } from "../fund-account/fund-balance-witness-signing";
import { signedReadWitnessKey } from "../settlement/signed-settlement-read-key";
import { readSignedSettlementContractSource } from "../settlement/signed-settlement-contract-source";
import { requireLegacyOperatingCents } from "../operating-ledger/operating-money-protocol";
import { upwardAmountRevisions } from "./upward-contract-amount.service";
import { excludedAmountYuan, reviewAppliesToVersion, latestEconomicReviews } from "./contract-economic-coverage";
import { BadRequestException, ForbiddenException, Injectable, ServiceUnavailableException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS, CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS,
  CONTRACT_RELATIONSHIP_LABELS, CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS,
  HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS,
  OWNER_SETTLEMENT_PAYMENT_READ_ROLE_KEYS, PROJECT_OVERVIEW_READ_ROLE_KEYS,
  SENSITIVE_LEDGER_READ_ROLE_KEYS, SETTLEMENT_LEDGER_READ_ROLE_KEYS,
  downstreamContractRelationship, isContractRelationship, normalizeBusinessAmount, operatingContractRelationship,
  type ContractRelationship, type ContractRelationshipLedger, type ContractRelationshipLedgerRow,
  type ContractRelationshipLedgerSourceMode,
  type ContractLedgerSection, type PaymentLedgerVoucherStatus, type RoleKey
} from "@jiangkong/shared-domain";
import { PrismaService } from "../database/prisma.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import {
  hasSensitiveLedgerReadRole,
  sensitiveBusinessReadAllowedBatch
} from "../auth/sensitive-business-read";

function readHistoricalUpwardAffiliateName(draftData: unknown): string | null {
  if (!draftData || typeof draftData !== "object" || Array.isArray(draftData)) return null;
  const authority = (draftData as Record<string, unknown>).historicalUpwardAuthority;
  if (!authority || typeof authority !== "object" || Array.isArray(authority)) return null;
  const affiliate = (authority as Record<string, unknown>).affiliate;
  if (!affiliate || typeof affiliate !== "object" || Array.isArray(affiliate)) return null;
  const name = (affiliate as Record<string, unknown>).name;
  return typeof name === "string" && name.trim() ? name.trim() : null;
}

const FULL_ROLES = new Set<RoleKey>(
  [...CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS, ...CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS].filter(
    (role) => role !== "super_admin"
  )
);
const SENSITIVE_PAYMENT_ROLES = new Set<RoleKey>(SENSITIVE_LEDGER_READ_ROLE_KEYS);
const SETTLEMENT_LEDGER_ROLES = new Set<RoleKey>(SETTLEMENT_LEDGER_READ_ROLE_KEYS);
const RECEIPT_LEDGER_ROLES = new Set<RoleKey>([
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "project_manager"
]);
const EXPORT_ROLES = new Set<RoleKey>(CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS);
const PROJECT_OVERVIEW_ROLES = new Set<RoleKey>(PROJECT_OVERVIEW_READ_ROLE_KEYS.filter((role) => role !== "super_admin"));
const AFFILIATE_CONTRACT_RECORD_READ_ROLES = new Set<RoleKey>([...PROJECT_OVERVIEW_ROLES, "contract_staff"]);
const HISTORICAL_TAKEOVER_ROLES = new Set<RoleKey>(HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS);
const OWNER_SETTLEMENT_READ_ROLES = new Set<RoleKey>(OWNER_SETTLEMENT_PAYMENT_READ_ROLE_KEYS);
const FORMAL_SETTLEMENT = ["effective", "partially_paid", "paid"];
const MAX_ROWS = 10000;
interface SignedSettlementLedgerRow {
  id: string;
  projectId: string;
  contractKind: string;
  number: string | null;
  amountYuan: string;
  reviewedAt: string;
  confirmedContractSource: Prisma.JsonValue;
}

export type RelationshipLedgerSourceMode = ContractRelationshipLedgerSourceMode;

export interface RelationshipLedgerQuery {
  projectId?: string;
  section?: ContractLedgerSection;
  relationship?: ContractRelationship;
  sourceMode?: RelationshipLedgerSourceMode;
  companyEntityId?: string;
  keyword?: string;
  dateFrom?: string;
  dateTo?: string;
  sort?: string;
  asOf?: string;
}

/** 分类台账只读取原业务事实，不复制单据，不以实付推算成本。 */
@Injectable()
export class ContractRelationshipLedgerService {
  constructor(private readonly prisma: PrismaService, private readonly visibility: ProjectVisibilityService) {}
  async list(
    actorUserId: string,
    query: RelationshipLedgerQuery = {},
    options: { requireExportRole?: boolean } = {}
  ): Promise<ContractRelationshipLedger> {
    const section = query.section ?? "contracts";
    const businessDate = query.asOf ?? new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(businessDate)) throw new BadRequestException("统计基准日格式不正确");
    const cutoff = new Date(`${businessDate}T23:59:59.999+08:00`);
    if (Number.isNaN(cutoff.getTime()) || new Date(`${businessDate}T00:00:00Z`).toISOString().slice(0,10) !== businessDate) throw new BadRequestException("统计基准日无效");
    if (!["contracts", "settlements", "payments", "receipts"].includes(section)) throw new BadRequestException("台账种类不正确");
    if (query.relationship && !isContractRelationship(query.relationship)) throw new BadRequestException("合同分类不正确");
    if (
      query.sourceMode &&
      ![
        "approved_new_contract",
        "post_sign_record",
        "legacy_takeover",
        "signed_settlement",
        "legacy_system_settlement",
        "company_execution",
        "affiliate_payment",
        "proxy_execution",
        "temp_advance_conversion"
      ].includes(query.sourceMode)
    ) {
      throw new BadRequestException("入账来源筛选参数不正确");
    }
    let fromBoundary: Date | null = null;
    if (query.dateFrom) {
      if (!/^\d{4}-\d{2}-\d{2}$/u.test(query.dateFrom)) throw new BadRequestException("开始日期格式不正确");
      fromBoundary = new Date(`${query.dateFrom}T00:00:00.000+08:00`);
      if (Number.isNaN(fromBoundary.getTime())) throw new BadRequestException("开始日期无效");
    }
    let toBoundary: Date | null = null;
    if (query.dateTo) {
      if (!/^\d{4}-\d{2}-\d{2}$/u.test(query.dateTo)) throw new BadRequestException("结束日期格式不正确");
      toBoundary = new Date(`${query.dateTo}T23:59:59.999+08:00`);
      if (Number.isNaN(toBoundary.getTime())) throw new BadRequestException("结束日期无效");
    }
    const keyword = query.keyword?.trim().toLowerCase() ?? "";
    return this.prisma.$transaction(async (tx) => {
      const visible = await this.visibility.visibleProjectIdsInTransaction(tx, actorUserId);
      if (query.projectId && !visible.includes(query.projectId)) throw new ForbiddenException("当前账号无权查看该项目台账");
      const selected = query.projectId ? [query.projectId] : visible;
      const roles = await this.visibility.effectiveRoleKeysByProjectInTransaction(tx, actorUserId, selected);
      const sectionProjectIds = section === "payments"
        ? selected.filter((id) => roles.get(id)?.some((role) => SENSITIVE_PAYMENT_ROLES.has(role)))
        : section === "settlements"
          ? selected.filter((id) => roles.get(id)?.some((role) => SETTLEMENT_LEDGER_ROLES.has(role)))
          : section === "receipts"
            ? selected.filter((id) => roles.get(id)?.some((role) => RECEIPT_LEDGER_ROLES.has(role)))
            : selected.filter((id) => roles.get(id)?.some((role) => FULL_ROLES.has(role)));
      const hasOnlySuperAdminInSelected =
        selected.length > 0 &&
        selected.every((id) => {
          const roleKeys = roles.get(id) ?? [];
          return roleKeys.includes("super_admin") && !roleKeys.some((r) => FULL_ROLES.has(r));
        });
      if (
        (query.projectId ||
          ((section === "payments" || section === "settlements" || section === "receipts" || hasOnlySuperAdminInSelected) &&
            selected.length > 0)) &&
        !sectionProjectIds.length
      ) {
        throw new ForbiddenException(
          section === "payments"
            ? "当前岗位无权读取合同付款台账"
            : section === "settlements"
              ? "当前岗位无权读取结算台账"
              : section === "receipts"
                ? "当前岗位无权读取收款资金台账"
                : hasOnlySuperAdminInSelected
                  ? "系统管理员仅限技术运维，无权读取业务合同台账"
                  : "当前岗位仅可查看合同摘要，不能读取金额台账"
        );
      }
      const projectIds = options.requireExportRole
        ? sectionProjectIds.filter((id) => roles.get(id)?.some((role) => EXPORT_ROLES.has(role)))
        : sectionProjectIds;
      if (options.requireExportRole && (query.projectId || selected.length > 0) && !projectIds.length) {
        throw new ForbiddenException("当前账号缺少导出所选项目台账的岗位权限");
      }
      if (!projectIds.length) return {...summarizeRelationshipLedger([], section),asOf:businessDate};
      const canOpenProjectOverview = (projectId: string) =>
        (roles.get(projectId) ?? []).some((role) => PROJECT_OVERVIEW_ROLES.has(role));
      const canOpenAffiliateContractRecordPage = (projectId: string) =>
        (roles.get(projectId) ?? []).some((role) => AFFILIATE_CONTRACT_RECORD_READ_ROLES.has(role));
      const canOpenHistoricalTakeoverPage = (projectId: string) =>
        (roles.get(projectId) ?? []).some((role) => HISTORICAL_TAKEOVER_ROLES.has(role));
      const canOpenOwnerSettlementPage = (projectId: string) =>
        (roles.get(projectId) ?? []).some((role) => OWNER_SETTLEMENT_READ_ROLES.has(role));
      const canOpenSignedSettlementPage = (projectId: string) =>
        (roles.get(projectId) ?? []).some((role) => role === "contract_staff" || role === "contract_director");
      const scope = { projectId: { in: projectIds } };
      const projects = await tx.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, name: true } });
      const isContractsSection = section === "contracts";
      const [contracts, external, upward, internalLinks] = section === "receipts"
        ? [[], [], [], []]
        : await Promise.all([
            tx.contract.findMany({ where: scope, take: MAX_ROWS + 1 }),
            tx.projectAffiliateContractFact.findMany({
              where: { ...scope, status: "confirmed", ...(isContractsSection ? { signedAt: { lte: cutoff } } : {}) },
              take: MAX_ROWS + 1
            }),
            tx.projectAffiliateCompanyContract.findMany({
              where: { ...scope, status: "confirmed", ...(isContractsSection ? { signedAt: { lte: cutoff } } : {}) },
              take: MAX_ROWS + 1
            }),
            tx.projectAffiliateSettlementFact.findMany({ where: { ...scope, status: "confirmed", affiliateCompanyContractId: { not: null } }, select: { contractLedgerId: true }, take: MAX_ROWS + 1 })
          ]);
      assertBounded(contracts, external, upward, internalLinks);
      const versions = section === "receipts" || !contracts.length
        ? []
        : await tx.contractVersion.findMany({
            where: {
              contractId: { in: contracts.map((c) => c.id) },
              effectiveAt: isContractsSection ? { not: null, lte: cutoff } : { not: null }
            },
            orderBy: { versionNo: "desc" },
            take: MAX_ROWS + 1
          });
      assertBounded(versions);
      const projectNames = new Map(projects.map((p) => [p.id, p.name]));
      const contractById = new Map(contracts.map((c) => [c.id, c]));
      const versionById = new Map(versions.map((v) => [v.id, v]));
      const upwardById = new Map(upward.map((c) => [c.id, c]));
      const externalById = new Map(external.map((c) => [c.id, c]));
      const externalByLedger = new Map<string, (typeof external)[number]>();
      const externalFactsByLedger = new Map<string, typeof external>();
      for (const c of external) {
        if (c.entryKind === "original") externalByLedger.set(c.ledgerId, c);
        const list = externalFactsByLedger.get(c.ledgerId);
        if (list) list.push(c);
        else externalFactsByLedger.set(c.ledgerId, [c]);
      }
      const legacyInternal = new Set(internalLinks.map((s) => s.contractLedgerId));
      const involvedCompanies = new Map<string,string>();
      const base = (projectId: string, id: string, relationship: ContractRelationship): ContractRelationshipLedgerRow => ({
        id, projectId, projectName: projectNames.get(projectId) ?? "项目", section, relationship,
        relationshipLabel: CONTRACT_RELATIONSHIP_LABELS[relationship], reference: "", name: "", signingParty: "待核对",
        counterparty: "待核对", companyEntityId: null, actualPayer: null, amountCents: null,
        amountLabel: section === "contracts" ? "合同承诺" : section === "settlements" ? "确认结算" : section === "payments" ? "实际付款" : "实际到账",
        occurredAt: "", statusLabel: "已确认", accountingEffect: "", detailPath: "/项目经营"
      });
      const normal = (contractId: string, versionId: string, id: string) => {
        const c = contractById.get(contractId); const v = versionById.get(versionId);
        if (!c) return null;
        if (!v) return { ...base(c.projectId, id, "unclassified"), contractId: c.id, reference: c.code ?? c.name, name: c.name, counterparty: c.counterparty, detailPath: `/合同管理/${encodeURIComponent(c.id)}` };
        const relationship = downstreamContractRelationship(v);
        const isUpward =
          relationship === "upward" ||
          v.signingSubjectType === "upward" ||
          isHistoricalUpwardDraft(v.draftData);
        return { ...base(c.projectId, id, relationship), contractId: c.id, reference: c.code ?? c.temporaryCode ?? c.name,
          name: c.name,
          signingParty: v.signingSubjectType === "affiliate" || isUpward
            ? (v.affiliateNameSnapshot ?? readHistoricalUpwardAffiliateName(v.draftData) ?? "待核对施工企业")
            : (v.companyEntityNameSnapshot ?? "待核对我方公司"),
          counterparty: c.counterparty, companyEntityId: v.companyEntityIdSnapshot,
          sourceMode: c.source === "historical_takeover" ? "legacy_takeover" as const : "approved_new_contract" as const,
          detailPath: `/合同管理/${encodeURIComponent(c.id)}` };
      };
      let rows: ContractRelationshipLedgerRow[] = [];
      const initiatorUserIdByRow = new WeakMap<ContractRelationshipLedgerRow, string | null>();
      const pushRow = (row: ContractRelationshipLedgerRow, initiatorUserId?: string | null) => {
        initiatorUserIdByRow.set(row, initiatorUserId ?? null);
        rows.push(row);
      };
      if (section === "contracts") {
        const seen = new Set<string>();
        const selectedVersions: typeof versions = [];
        for (const v of versions) {
          const c = contractById.get(v.contractId);
          if (seen.has(v.contractId) || (c?.voidedAt && c.voidedAt <= cutoff)) continue;
          seen.add(v.contractId);
          if (c && isBridgedChangeSupplementCarrier(c, v)) continue;
          selectedVersions.push(v);
        }
        const signedChangeDeltaByVersion = await readSignedChangeNetDeltaUnitsByVersion(
          tx,
          selectedVersions.map((v) => ({
            versionId: v.id,
            contractId: v.contractId,
            projectId: contractById.get(v.contractId)?.projectId ?? ""
          })),
          cutoff
        );
        for (const v of selectedVersions) {
          const row = normal(v.contractId, v.id, v.id); if (!row) continue;
          const c = contractById.get(v.contractId);
          const createdAt = toIsoTimestamp(c?.createdAt) ?? toIsoTimestamp(v.createdAt) ?? v.effectiveAt!.toISOString();
          const isV2EmptyAmount =
            v.numericProtocolVersion === 2 &&
            (v.amountYuan === null || v.amountYuan === undefined) &&
            v.amountCents === 0n;
          const isUnlimited =
            v.amountLimitType === "uncapped" ||
            v.amountLimitType === "unlimited" ||
            isV2EmptyAmount;
          const baseUnits = isUnlimited
            ? null
            : v.numericProtocolVersion === 2 && v.amountYuan !== null && v.amountYuan !== undefined
              ? (scaledYuan4(v.amountYuan) ?? v.amountCents * 100n)
              : v.amountCents * 100n;
          const baseAmountCents =
            baseUnits === null
              ? null
              : baseUnits % 100n === 0n
                ? (baseUnits / 100n).toString()
                : roundUnits4ToCents(baseUnits).toString();
          const netDeltaUnits = isUnlimited ? 0n : (signedChangeDeltaByVersion.get(v.id) ?? 0n);
          if (netDeltaUnits !== 0n && baseUnits !== null) {
            const effectiveUnits = baseUnits + netDeltaUnits;
            const exactCents = effectiveUnits % 100n === 0n ? (effectiveUnits / 100n).toString() : null;
            const baseDocumentCents =
              baseAmountCents ?? roundUnits4ToCents(baseUnits).toString();
            pushRow({
              ...row,
              documentAmountCents: baseDocumentCents,
              ...(baseUnits % 100n !== 0n ? { documentAmountYuan: formatYuan4(baseUnits) } : {}),
              amountCents: exactCents,
              ...(exactCents === null ? { amountYuan: formatYuan4(effectiveUnits) } : {}),
              occurredAt: v.effectiveAt!.toISOString(),
              createdAt,
              accountingEffect: row.relationship === "upward"
                ? "对上往来依据；不并入下游合同额及项目成本"
                : "按已复核补充协议调整后合同承诺；结算后确认成本"
            }, c?.ownerUserId);
          } else if (baseUnits !== null) {
            const exactCents = baseUnits % 100n === 0n ? (baseUnits / 100n).toString() : null;
            pushRow({
              ...row,
              amountCents: exactCents,
              ...(exactCents === null ? { amountYuan: formatYuan4(baseUnits) } : {}),
              occurredAt: v.effectiveAt!.toISOString(),
              createdAt,
              accountingEffect: row.relationship === "upward"
                ? "对上往来依据；不并入下游合同额及项目成本"
                : "仅合同承诺；结算后确认成本"
            }, c?.ownerUserId);
          } else {
            pushRow({
              ...row,
              amountCents: null,
              occurredAt: v.effectiveAt!.toISOString(),
              createdAt,
              accountingEffect: row.relationship === "upward"
                ? "对上往来依据；不并入下游合同额及项目成本"
                : "仅合同承诺；结算后确认成本"
            }, c?.ownerUserId);
          }
        }
        for (const c of externalByLedger.values()) {
          const facts = externalFactsByLedger.get(c.ledgerId) ?? [];
          const classification = legacyInternal.has(c.ledgerId) ? "unclassified" : "outside";
          const sourceMode = c.sourceMode === "approved_new_contract" ? "approved_new_contract" as const : "post_sign_record" as const;
          pushRow({ ...base(c.projectId, c.id, classification), reference: c.externalContractReference, name: c.externalContractReference,
            signingParty: c.affiliateNameSnapshot, counterparty: c.counterpartyName,
            amountCents: c.amountCents === null ? null : facts.reduce((sum, f) => sum + (f.effectDirection === "decrease" ? -1n : 1n) * (f.amountCents ?? 0n), 0n).toString(),
            occurredAt: c.signedAt.toISOString(),
            createdAt: toIsoTimestamp(c.createdAt) ?? c.signedAt.toISOString(),
            detailPath: c.approvalApplicationId
              ? `/合同工作台/表外对上/${encodeURIComponent(c.approvalApplicationId)}`
              : canOpenAffiliateContractRecordPage(c.projectId)
                ? `/合同工作台/已签补录?type=outside&projectId=${encodeURIComponent(c.projectId)}`
                : "",
            sourceMode,
            approvalApplicationId: c.approvalApplicationId ?? null,
            accountingEffect: classification === "unclassified" ? "存在旧对上关联，待核对；不并入下游合计" : "仅合同承诺；结算后确认成本" }, c.recordedByUserId);
        }
        const upwardRevisions=await upwardAmountRevisions(tx,upward.map(c=>c.id),cutoff);
        const upwardRevisionByContractId = new Map<string, (typeof upwardRevisions)[number]>();
        for (const r of upwardRevisions) if (!upwardRevisionByContractId.has(r.contractId)) upwardRevisionByContractId.set(r.contractId, r);
        for (const c of upward) {
          const revision=upwardRevisionByContractId.get(c.id);
          const sourceMode = c.sourceMode === "approved_new_contract" ? "approved_new_contract" as const : "post_sign_record" as const;
          pushRow({ ...base(c.projectId, c.id, "upward"), reference: c.contractReference, name: c.contractName,
            signingParty: c.affiliateNameSnapshot, counterparty: c.companyEntityNameSnapshot, companyEntityId: c.companyEntityId,
            amountCents: (revision?revision.amountCents:c.amountCents)?.toString() ?? null,documentAmountCents:c.amountCents?.toString(), occurredAt: c.signedAt.toISOString(),
            createdAt: toIsoTimestamp(c.createdAt) ?? c.signedAt.toISOString(),
            detailPath: c.approvalApplicationId
              ? `/合同工作台/表外对上/${encodeURIComponent(c.approvalApplicationId)}`
              : canOpenAffiliateContractRecordPage(c.projectId)
                ? `/合同工作台/已签补录?type=upward&projectId=${encodeURIComponent(c.projectId)}`
                : "",
            sourceMode,
            approvalApplicationId: c.approvalApplicationId ?? null,
            accountingEffect: revision?"按已确认修订后完整金额；原签文书保留，不新增收入成本":"对上往来依据；不并入下游合同额及项目成本" }, c.recordedByUserId);
        }
        const owners = await tx.projectOwnerContract.findMany({ where: { ...scope, status: { in: ["effective", "confirmed"] }, signedAt: { lte: cutoff }, OR: [{ voidedAt: null }, { voidedAt: { gt: cutoff } }] }, take: MAX_ROWS + 1 }); assertBounded(owners);
        const ownerIds = owners.map((c) => c.id);
        const ownerSupplements = ownerIds.length && typeof tx.projectOwnerContractSupplement?.findMany === "function"
          ? await tx.projectOwnerContractSupplement.findMany({
              where: {
                ownerContractId: { in: ownerIds },
                status: { in: ["effective", "confirmed"] },
                signedAt: { lte: cutoff },
                OR: [{ voidedAt: null }, { voidedAt: { gt: cutoff } }]
              }
            })
          : [];
        const supplementDeltaByOwnerId = new Map<string, bigint>();
        for (const s of ownerSupplements) {
          const delta = s.changeDirection === "decrease" ? -s.amountDeltaCents : s.changeDirection === "increase" ? s.amountDeltaCents : 0n;
          supplementDeltaByOwnerId.set(s.ownerContractId, (supplementDeltaByOwnerId.get(s.ownerContractId) ?? 0n) + delta);
        }
        for (const c of owners) {
          const delta = supplementDeltaByOwnerId.get(c.id) ?? 0n;
          const amountCents = c.amountCents !== null
            ? (c.amountCents + delta > 0n ? c.amountCents + delta : 0n).toString()
            : c.estimatedAmountCents !== null && c.estimatedAmountCents !== undefined
              ? (c.estimatedAmountCents + delta > 0n ? c.estimatedAmountCents + delta : 0n).toString()
              : null;
          const ownerContractorName = c.generalContractorNameSnapshot ?? c.affiliateNameSnapshot ?? "施工企业";
          if (c.generalContractorCompanyEntityId) {
            involvedCompanies.set(c.generalContractorCompanyEntityId, ownerContractorName);
          }
          pushRow({ ...base(c.projectId, c.id, "owner"), reference: c.contractCode, name: c.contractName,
            signingParty: c.ownerName, counterparty: ownerContractorName,
            companyEntityId: c.generalContractorCompanyEntityId ?? null,
            amountCents, occurredAt: c.signedAt.toISOString(),
            createdAt: toIsoTimestamp(c.createdAt) ?? c.signedAt.toISOString(),
            detailPath: `/合同工作台/已签补录?type=owner&projectId=${encodeURIComponent(c.projectId)}`,
            sourceMode: "post_sign_record",
            accountingEffect: c.amountCents === null ? "业主合同依据（无固定总价）；结算确认项目收入" : delta !== 0n ? "业主合同依据（含已确认补充协议）；结算确认项目收入" : "业主合同依据；结算确认项目收入" }, c.recordedByUserId);
        }
      } else if (section === "settlements") {
        const [settlements, externalSettlements, ownerSettlements, ownerSettlementEntries, signedSettlements, confirmedTakeovers] = await Promise.all([
          tx.settlement.findMany({ where: { ...scope, status: { in: FORMAL_SETTLEMENT } }, take: MAX_ROWS + 1 }),
          tx.projectAffiliateSettlementFact.findMany({ where: { ...scope, status: "confirmed" }, take: MAX_ROWS + 1 }),
          tx.projectUpstreamSettlement.findMany({ where: { ...scope, status: "confirmed", OR:[{voidedAt:null},{voidedAt:{gt:cutoff}}] }, take: MAX_ROWS + 1 }),
          typeof (tx as unknown as { projectOwnerSettlementEntry?: { findMany?: unknown } }).projectOwnerSettlementEntry?.findMany === "function"
            ? tx.projectOwnerSettlementEntry.findMany({ where: { ...scope, settledAt: { lte: cutoff } }, take: MAX_ROWS + 1 })
            : Promise.resolve([]),
          readSignedSettlements(tx, actorUserId, projectIds, cutoff),
          typeof tx.contractTakeover?.findMany === "function"
            ? tx.contractTakeover.findMany({
                where: { ...scope, takeoverStatus: "confirmed", activatedAt: { not: null } },
                select: {
                  id: true,
                  projectId: true,
                  contractId: true,
                  contractVersionId: true,
                  historicalInitialSettlementId: true,
                  historicalSettledCents: true,
                  historicalBalanceConfirmedAt: true,
                  activatedAt: true,
                  createdAt: true
                },
                take: MAX_ROWS + 1
              })
            : Promise.resolve([])
        ]); assertBounded(settlements, externalSettlements, ownerSettlements, ownerSettlementEntries, signedSettlements, confirmedTakeovers);
        const nonSensitiveLegacySettlements = settlements.filter(
          (s) =>
            !(s.sourceType === "historical_takeover" || Boolean(s.sourceTakeoverId)) &&
            !hasSensitiveLedgerReadRole("settlement", roles.get(s.projectId) ?? [])
        );
        const allowedLegacySettlementDetailIds = nonSensitiveLegacySettlements.length
          ? await sensitiveBusinessReadAllowedBatch(
              tx,
              "settlement",
              actorUserId,
              nonSensitiveLegacySettlements.map((s) => ({
                businessId: s.id,
                roleKeys: roles.get(s.projectId) ?? [],
                preparedByUserId: s.preparedByUserId
              }))
            )
          : new Set<string>();
        const canOpenLegacySettlementDetail = (s: { id: string; projectId: string }) =>
          hasSensitiveLedgerReadRole("settlement", roles.get(s.projectId) ?? []) ||
          allowedLegacySettlementDetailIds.has(s.id);
        const takeoverById = new Map(confirmedTakeovers.map((takeover) => [takeover.id, takeover]));
        const takeoverByInitialSettlementId = new Map(
          confirmedTakeovers
            .filter((takeover) => Boolean(takeover.historicalInitialSettlementId))
            .map((takeover) => [takeover.historicalInitialSettlementId!, takeover])
        );
        const takeoverIdsWithSettlementRow = new Set<string>();
        const settlementIds = settlements.map(s=>s.id);
        const [settlementFacts, archives] = settlementIds.length
          ? await Promise.all([
              tx.operatingFact.findMany({where:{...scope,sourceType:"settlement",status:"confirmed",sourceBusinessId:{in:settlementIds}}}),
              tx.settlementArchiveFile.findMany({where:{settlementId:{in:settlementIds},status:"confirmed"},orderBy:{confirmedAt:"asc"}})
            ])
          : [[], []];
        const settlementFactByBusinessId = new Map<string, (typeof settlementFacts)[number]>();
        for (const f of settlementFacts) if (f.sourceBusinessId && !settlementFactByBusinessId.has(f.sourceBusinessId)) settlementFactByBusinessId.set(f.sourceBusinessId, f);
        const firstArchiveBySettlementId = new Map<string, (typeof archives)[number]>();
        for (const a of archives) if (!firstArchiveBySettlementId.has(a.settlementId)) firstArchiveBySettlementId.set(a.settlementId, a);
        for (const s of settlements) {
          const row = normal(s.contractId, s.contractVersionId, s.id);
          if (!row) continue;
          const isHistoricalOpening =
            s.sourceType === "historical_takeover" || Boolean(s.sourceTakeoverId);
          if (isHistoricalOpening) {
            const linkedTakeover =
              (s.sourceTakeoverId ? takeoverById.get(s.sourceTakeoverId) : undefined) ??
              takeoverByInitialSettlementId.get(s.id);
            const takeoverId = s.sourceTakeoverId ?? linkedTakeover?.id ?? null;
            if (takeoverId) takeoverIdsWithSettlementRow.add(takeoverId);
            const contractRecord = contractById.get(s.contractId);
            if (contractRecord?.voidedAt && contractRecord.voidedAt <= cutoff) continue;
            const contractCode = contractRecord?.code ?? contractRecord?.temporaryCode ?? null;
            const occurred =
              settlementFactByBusinessId.get(s.id)?.occurredAt ??
              linkedTakeover?.historicalBalanceConfirmedAt ??
              linkedTakeover?.activatedAt ??
              s.periodEnd ??
              firstArchiveBySettlementId.get(s.id)?.confirmedAt ??
              s.createdAt;
            pushRow({
              ...row,
              reference: contractCode ? `${contractCode} · 历史期初` : "历史接管期初",
              sourceMode: "legacy_takeover",
              statusLabel: "历史期初已确认",
              amountCents: s.amountCents.toString(),
              occurredAt: occurred.toISOString(),
              createdAt: toIsoTimestamp(s.createdAt) ?? occurred.toISOString(),
              accountingEffect:
                row.relationship === "upward"
                  ? "历史接管期初对上结算；项目整体不计收入或成本"
                  : "历史接管期初已确认结算；付款不再次计成本",
              detailPath: takeoverId
                ? canOpenHistoricalTakeoverPage(s.projectId)
                  ? `/历史合同接管?projectId=${encodeURIComponent(s.projectId)}&takeoverId=${encodeURIComponent(takeoverId)}`
                  : ""
                : `/合同管理/${encodeURIComponent(s.contractId)}`
            }, s.preparedByUserId ?? contractRecord?.ownerUserId);
          } else {
            const occurredAtIso = (settlementFactByBusinessId.get(s.id)?.occurredAt??s.periodEnd??firstArchiveBySettlementId.get(s.id)?.confirmedAt??s.createdAt).toISOString();
            pushRow({
              ...row,
              reference: s.code,
              sourceMode: "legacy_system_settlement",
              statusLabel: "已生效",
              amountCents: s.amountCents.toString(),
              occurredAt: occurredAtIso,
              createdAt: toIsoTimestamp(s.createdAt) ?? occurredAtIso,
              accountingEffect: row.relationship === "upward" ? "我方对上应收；项目整体不计收入或成本" : "确认下游成本；付款不再次计成本",
              detailPath: canOpenLegacySettlementDetail(s) ? `/结算管理/${encodeURIComponent(s.id)}` : ""
            }, s.preparedByUserId ?? contractById.get(s.contractId)?.ownerUserId);
          }
        }
        // 兜底合成：已确认历史接管且有期初累计已结算、但未写入旧 Settlement 表（如无等级接管）的只读期初行，绝不重复计算。
        for (const takeover of confirmedTakeovers) {
          if (takeoverIdsWithSettlementRow.has(takeover.id)) continue;
          const settledCents = BigInt(takeover.historicalSettledCents ?? 0n);
          if (settledCents <= 0n) continue;
          const row = normal(takeover.contractId, takeover.contractVersionId, `historical-opening-settlement:${takeover.id}`);
          if (!row) continue;
          const contractRecord = contractById.get(takeover.contractId);
          if (contractRecord?.voidedAt && contractRecord.voidedAt <= cutoff) continue;
          const contractCode = contractRecord?.code ?? contractRecord?.temporaryCode ?? null;
          const occurred = takeover.historicalBalanceConfirmedAt ?? takeover.activatedAt ?? takeover.createdAt ?? cutoff;
          pushRow({
            ...row,
            reference: contractCode ? `${contractCode} · 历史期初` : "历史接管期初",
            sourceMode: "legacy_takeover",
            statusLabel: "历史期初已确认",
            amountCents: settledCents.toString(),
            occurredAt: occurred.toISOString(),
            createdAt: toIsoTimestamp(takeover.createdAt) ?? occurred.toISOString(),
            accountingEffect:
              row.relationship === "upward"
                ? "历史接管期初对上结算；项目整体不计收入或成本"
                : "历史接管期初已确认结算；付款不再次计成本",
            detailPath: canOpenHistoricalTakeoverPage(takeover.projectId)
              ? `/历史合同接管?projectId=${encodeURIComponent(takeover.projectId)}&takeoverId=${encodeURIComponent(takeover.id)}`
              : ""
          }, contractRecord?.ownerUserId);
        }
        for (const s of externalSettlements) {
          const upper = s.affiliateCompanyContractId ? upwardById.get(s.affiliateCompanyContractId) : null;
          const relationship = s.affiliateCompanyContractId ? upper ? "upward" : "unclassified" : legacyInternal.has(s.contractLedgerId) ? "unclassified" : "outside";
          pushRow({ ...base(s.projectId, s.id, relationship), reference: s.periodLabel, name: s.periodLabel,
            signingParty: s.affiliateNameSnapshot, counterparty: s.counterpartyName, companyEntityId: upper?.companyEntityId ?? null,
            sourceMode: "post_sign_record", statusLabel: "已确认",
            amountCents: signed(s.amountCents, s.effectDirection), occurredAt: s.settledAt.toISOString(),
            createdAt: toIsoTimestamp(s.createdAt) ?? s.settledAt.toISOString(),
            accountingEffect:
              relationship === "upward" ? "我方对上应收；项目整体不计收入或成本" : relationship === "outside" ? "确认表外下游成本" : "主体关系待核对",
            detailPath: canOpenProjectOverview(s.projectId)
              ? `/项目经营?projectId=${encodeURIComponent(s.projectId)}&tab=affiliate-business&subTab=settlement`
              : "" }, s.recordedByUserId);
        }
        for (const s of ownerSettlements) pushRow({ ...base(s.projectId, s.id, "owner"), reference: s.periodLabel, name: s.periodLabel,
          signingParty: s.approvingPartyName, counterparty: s.affiliateNameSnapshot ?? "施工企业",
          sourceMode: "post_sign_record", statusLabel: "已确认",
          amountCents: s.approvedAmountCents.toString(), occurredAt: s.settledAt.toISOString(),
          createdAt: toIsoTimestamp(s.createdAt) ?? s.settledAt.toISOString(),
          accountingEffect: "业主确认结算形成项目收入",
          detailPath: canOpenOwnerSettlementPage(s.projectId)
            ? `/业主结算与收款?projectId=${encodeURIComponent(s.projectId)}`
            : "" }, s.recordedByUserId);
        const affiliateAssignmentIds = [
          ...new Set(
            ownerSettlementEntries
              .map((entry) => entry.affiliateAssignmentId)
              .filter((id): id is string => typeof id === "string" && id.length > 0)
          )
        ];
        const affiliateAssignments =
          affiliateAssignmentIds.length > 0 &&
          typeof (tx as unknown as { projectAffiliateAssignment?: { findMany?: unknown } }).projectAffiliateAssignment?.findMany === "function"
            ? await tx.projectAffiliateAssignment.findMany({
                where: { id: { in: affiliateAssignmentIds } },
                select: { id: true, affiliateNameSnapshot: true }
              })
            : [];
        const affiliateNameByAssignmentId = new Map(
          affiliateAssignments.map((item) => [item.id, item.affiliateNameSnapshot])
        );
        for (const entry of ownerSettlementEntries) {
          const normalizedYuan = normalizeBusinessAmount(entry.amountYuan.toString(), { allowNegative: true });
          const exactUnits = normalizedYuan !== null ? BigInt(normalizedYuan.replace(".", "")) : null;
          const periodText = entry.periodLabel?.trim() || "";
          const remarkText = entry.remark?.trim() || "";
          const counterpartyName =
            affiliateNameByAssignmentId.get(entry.affiliateAssignmentId)?.trim() || "施工企业";
          pushRow({
            ...base(entry.projectId, entry.id, "owner"),
            reference: periodText || "业主结算",
            name: periodText || remarkText || "业主结算登记",
            signingParty: entry.ownerName,
            counterparty: counterpartyName,
            sourceMode: "post_sign_record",
            statusLabel: "已确认",
            ...(normalizedYuan !== null ? { amountYuan: normalizedYuan } : {}),
            amountCents: exactUnits !== null && exactUnits % 100n === 0n ? (exactUnits / 100n).toString() : null,
            occurredAt: entry.settledAt.toISOString(),
            createdAt: toIsoTimestamp(entry.recordedAt) ?? entry.settledAt.toISOString(),
            accountingEffect: "业主确认结算形成项目收入",
            detailPath: canOpenOwnerSettlementPage(entry.projectId)
              ? `/业主结算与收款?projectId=${encodeURIComponent(entry.projectId)}`
              : ""
          }, entry.recordedByUserId);
        }
        const signedMetaById = new Map<string, { ownerUserId: string | null; createdAt: Date | null }>();
        if (signedSettlements.length > 0 && typeof tx.signedContractSettlement?.findMany === "function") {
          try {
            const signedMetaRows = await tx.signedContractSettlement.findMany({
              where: { id: { in: signedSettlements.map((item) => item.id) } },
              select: { id: true, ownerUserId: true, createdAt: true }
            });
            for (const item of signedMetaRows) {
              signedMetaById.set(item.id, { ownerUserId: item.ownerUserId ?? null, createdAt: item.createdAt ?? null });
            }
          } catch {
            // 受限运行时角色或精简单测桩未开放直读时，安全降级到 reviewedAt。
          }
        }
        for (const s of signedSettlements) {
          if (!s.reviewedAt || !s.amountYuan) throw new BadRequestException("已确认结算金额或日期待核对");
          const frozen = readSignedSettlementContractSource(s.confirmedContractSource, s.contractKind);
          let row: ContractRelationshipLedgerRow | null = null;
          if (frozen) {
            row = { ...base(s.projectId, s.id, frozen.relationship), name: frozen.name,
              signingParty: frozen.signingParty ?? "签约主体待核对", counterparty: frozen.counterparty ?? "相对方待核对", companyEntityId: frozen.companyEntityId };
          }
          const effective = row ?? { ...base(s.projectId, s.id, "unclassified"), name: "结算合同关系待核对" };
          const amountYuan = s.amountYuan;
          const exactUnits = BigInt(amountYuan.replace(".", ""));
          const signedMeta = signedMetaById.get(s.id);
          pushRow({ ...effective, reference: s.number ?? "编号待核对",
            sourceMode: "signed_settlement", statusLabel: "已复核入账",
            amountYuan, amountCents: exactUnits % 100n === 0n ? (exactUnits / 100n).toString() : null,
            occurredAt: s.reviewedAt,
            createdAt: toIsoTimestamp(signedMeta?.createdAt) ?? s.reviewedAt,
            accountingEffect: effective.relationship === "upward" ? "确认对上往来，项目整体不计收入或成本"
              : effective.relationship === "unclassified" ? "结算已确认，签约关系待核对" : "确认下游结算，付款不再次确认结算",
            detailPath: canOpenSignedSettlementPage(s.projectId)
              ? `/结算工作台/已签登记?projectId=${encodeURIComponent(s.projectId)}&settlementId=${encodeURIComponent(s.id)}`
              : "" }, signedMeta?.ownerUserId);
        }
      } else if (section === "payments") {
        const [proxyPayments, frozenPayments] = await Promise.all([
          tx.projectProxyPayment.findMany({ where: { ...scope, OR:[{voidedAt:null},{voidedAt:{gt:cutoff}}] }, take: MAX_ROWS + 1 }),
          tx.operatingFact.findMany({ where: { ...scope, status: "confirmed", sourceType: { in: ["project_proxy_payment", "payment_execution"] } },
            select: { sourceType: true, sourceBusinessId: true, sourceSnapshot: true, affiliateNameSnapshot: true }, take: MAX_ROWS + 1 })
        ]); assertBounded(proxyPayments, frozenPayments);
        const frozenBySource = new Map(frozenPayments.map((f) => [`${f.sourceType}:${f.sourceBusinessId}`, f]));
        // 旧代付记录未冻结合同版本，不能拿当前合同版本重算历史签约关系。
        for (const p of proxyPayments) {
          const frozen = frozenBySource.get(`project_proxy_payment:${p.id}`);
          const relationship = frozen ? operatingContractRelationship(frozen.sourceType, frozen.sourceSnapshot) : "unclassified";
          if (relationship === "upward") continue;
          const hasVoucher = Boolean(p.voucherFileId);
          pushRow({ ...base(p.projectId, p.id, relationship), reference: "施工企业付款登记", name: p.description ?? "施工企业实际付款",
            signingParty: relationship === "outside" ? p.affiliateNameSnapshot ?? "待核对施工企业" : "待核对原债务主体",
            counterparty: p.paidTargetName, actualPayer: p.affiliateNameSnapshot ?? frozen?.affiliateNameSnapshot ?? "待核对实际付款方",
            sourceMode: "affiliate_payment",
            voucherStatus: hasVoucher ? "uploaded" : "pending",
            voucherStatusLabel: hasVoucher ? "已传凭证" : "待补凭证",
            amountCents: p.amountCents.toString(), occurredAt: p.paidAt.toISOString(),
            createdAt: toIsoTimestamp(p.createdAt) ?? p.paidAt.toISOString(),
            detailPath: canOpenProjectOverview(p.projectId)
              ? `/项目经营?projectId=${encodeURIComponent(p.projectId)}&tab=affiliate-business`
              : "",
            accountingEffect: relationship === "unclassified" ? "真实实付保留；签约关系待核对，不凭付款方判定分类" : "施工企业实际付款及核销；不再次确认成本" }, p.recordedByUserId);
        }
        const requests = await tx.paymentRequest.findMany({ where: scope, take: MAX_ROWS + 1 }); assertBounded(requests);
        const requestById = new Map(requests.map((r) => [r.id, r]));
        const takeovers = await tx.contractTakeover.findMany({
          where: { ...scope, activatedAt: { not: null } },
          select: {
            id: true,
            contractId: true,
            contractVersionId: true,
            takeoverLevel: true,
            takeoverStatus: true,
            historicalPaidCents: true,
            historicalProxyPaidCents: true,
            historicalAdvancePaidCents: true,
            historicalAdvanceDeductedCents: true,
            activatedAt: true,
            createdAt: true
          },
          take: MAX_ROWS + 1
        }); assertBounded(takeovers);
        const historicalPayments = await tx.contractTakeoverHistoricalPayment.findMany({ where: { takeoverId: { in: takeovers.map((t) => t.id) }, status: "activated" }, take: MAX_ROWS + 1 }); assertBounded(historicalPayments);
        const takeoverById = new Map(takeovers.map((t) => [t.id, t]));
        const takeoverIdsWithDetailedPayments = new Set(historicalPayments.map((payment) => payment.takeoverId));
        for (const payment of historicalPayments) {
          const takeover = takeoverById.get(payment.takeoverId); if (!takeover) continue;
          const row = normal(takeover.contractId, takeover.contractVersionId, payment.id); if (!row || row.relationship === "upward") continue;
          pushRow({ ...row, sourceMode: "legacy_takeover", voucherStatus: "not_applicable", voucherStatusLabel: "历史接管留存", actualPayer: payment.payerName ?? "待核对实际付款方", amountCents: payment.amountCents.toString(), occurredAt: payment.paidAt.toISOString(),
            createdAt: toIsoTimestamp(payment.createdAt) ?? payment.paidAt.toISOString(),
            accountingEffect: "已激活历史实付；不重复确认成本", detailPath: canOpenHistoricalTakeoverPage(row.projectId) ? `/历史合同接管?projectId=${encodeURIComponent(row.projectId)}&takeoverId=${encodeURIComponent(takeover.id)}` : "" }, contractById.get(takeover.contractId)?.ownerUserId);
        }
        // B8：同时放开老历史接管与极简接管无逐笔明细时的汇总期初实付（已通过 takeoverIdsWithDetailedPayments 去重防双算）。
        for (const takeover of takeovers) {
          if (takeoverIdsWithDetailedPayments.has(takeover.id)) continue;
          if (takeover.takeoverStatus !== "confirmed") continue;
          const version = versionById.get(takeover.contractVersionId);
          if (!version) continue;
          const paidCents = BigInt(takeover.historicalPaidCents ?? 0n);
          const proxyPaidCents = BigInt(takeover.historicalProxyPaidCents ?? 0n);
          // 历史预付被旧 Settlement 抵扣时不会生成新的实付流水，也不会并入 historicalPaidCents；
          // 因此台账汇总必须按 paidAdvanceOutsideHistoricalPaidCents 计入全额历史预付（NONE 级仍为 0n）。
          const advanceOutsidePaidCents = historicalAdvancePaymentBasis({
            takeoverLevel: takeover.takeoverLevel,
            historicalAdvancePaidCents: BigInt(takeover.historicalAdvancePaidCents ?? 0n),
            historicalAdvanceDeductedCents: BigInt(takeover.historicalAdvanceDeductedCents ?? 0n)
          }).paidAdvanceOutsideHistoricalPaidCents;
          const totalPaidCents = paidCents + advanceOutsidePaidCents + proxyPaidCents;
          if (totalPaidCents <= 0n || !takeover.activatedAt) continue;
          const rowId = isSimpleTakeoverDraft(version.draftData)
            ? `simple-opening-paid:${takeover.id}`
            : `historical-opening-paid:${takeover.id}`;
          const row = normal(takeover.contractId, takeover.contractVersionId, rowId);
          if (!row || row.relationship === "upward") continue;
          pushRow({
            ...row,
            sourceMode: "legacy_takeover",
            voucherStatus: "not_applicable",
            voucherStatusLabel: "历史接管留存",
            actualPayer: row.signingParty,
            amountCents: totalPaidCents.toString(),
            occurredAt: takeover.activatedAt.toISOString(),
            createdAt: toIsoTimestamp(takeover.createdAt) ?? takeover.activatedAt.toISOString(),
            accountingEffect:
              advanceOutsidePaidCents > 0n
                ? "历史合同接管期初已付（含历史预付余额；核销期初应付/历史已付成本，不扣减当前可用资金）"
                : "历史合同接管期初已付（核销期初应付/历史已付成本，不扣减当前可用资金）",
            detailPath: canOpenHistoricalTakeoverPage(row.projectId)
              ? `/历史合同接管?projectId=${encodeURIComponent(row.projectId)}&takeoverId=${encodeURIComponent(takeover.id)}`
              : ""
          }, contractById.get(takeover.contractId)?.ownerUserId);
        }
        const contractIdsInScope = [...contractById.keys()];
        const [executions, payments, convertedTempAdvances] = await Promise.all([
          tx.paymentExecution.findMany({ where: { paymentRequestId: { in: requests.map((r) => r.id) } }, include: { payerAttestation: true }, take: MAX_ROWS + 1 }),
          tx.projectAffiliatePaymentFact.findMany({ where: { ...scope, status: "confirmed" }, take: MAX_ROWS + 1 }),
          contractIdsInScope.length &&
          typeof (tx as unknown as { temporaryContractAdvanceContractConversion?: { findMany?: unknown } })
            .temporaryContractAdvanceContractConversion?.findMany === "function"
            ? tx.temporaryContractAdvanceContractConversion.findMany({
                where: { contractId: { in: contractIdsInScope }, convertedAt: { lte: cutoff } },
                include: {
                  advance: {
                    select: {
                      id: true,
                      code: true,
                      payerCompanyEntityId: true,
                      payerCompanyNameSnapshot: true,
                      applicantUserId: true,
                      executions: {
                        orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }],
                        take: 1,
                        select: { paidAt: true }
                      }
                    }
                  }
                },
                take: MAX_ROWS + 1
              })
            : Promise.resolve([])
        ]); assertBounded(executions, payments, convertedTempAdvances);
        const executionIds = executions.map((e) => e.id).filter((id): id is string => typeof id === "string" && id.length > 0);
        const [executionRefunds, executionCorrections, supplementaryVouchers, outboundLoanOffsets] = await Promise.all([
          executionIds.length &&
          typeof (tx as unknown as { paymentExecutionRefund?: { findMany?: unknown } })
            .paymentExecutionRefund?.findMany === "function"
            ? tx.paymentExecutionRefund.findMany({
                where: {
                  paymentExecutionId: { in: executionIds },
                  executionType: "payment_execution",
                  receivedAt: { lte: cutoff }
                },
                select: { paymentExecutionId: true, amountCents: true }
              })
            : Promise.resolve([]),
          executionIds.length &&
          typeof (tx as unknown as { paymentExecutionCorrection?: { findMany?: unknown } })
            .paymentExecutionCorrection?.findMany === "function"
            ? tx.paymentExecutionCorrection.findMany({
                where: {
                  paymentExecutionId: { in: executionIds },
                  status: "confirmed",
                  confirmedAt: { lte: cutoff }
                },
                orderBy: [{ confirmedAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
                select: {
                  id: true,
                  paymentExecutionId: true,
                  amountDeltaCents: true,
                  correctedPaidAt: true,
                  confirmedAt: true,
                  createdAt: true
                }
              })
            : Promise.resolve([]),
          executionIds.length &&
          typeof (tx as unknown as { registeredPaymentVoucher?: { findMany?: unknown } })
            .registeredPaymentVoucher?.findMany === "function"
            ? tx.registeredPaymentVoucher.findMany({
                where: { executionId: { in: executionIds } },
                select: { executionId: true, fileId: true }
              })
            : Promise.resolve([]),
          executionIds.length &&
          typeof (tx as unknown as { paymentExecutionOutboundLoanOffset?: { findMany?: unknown } })
            .paymentExecutionOutboundLoanOffset?.findMany === "function"
            ? tx.paymentExecutionOutboundLoanOffset.findMany({
                where: {
                  paymentExecutionId: { in: executionIds },
                  status: "confirmed",
                  reversedAt: null
                },
                select: { paymentExecutionId: true, cashPaidCents: true }
              })
            : Promise.resolve([])
        ]);
        const refundByExecutionId = new Map<string, bigint>();
        for (const refund of executionRefunds) {
          if (!refund.paymentExecutionId) continue;
          refundByExecutionId.set(
            refund.paymentExecutionId,
            (refundByExecutionId.get(refund.paymentExecutionId) ?? 0n) + refund.amountCents
          );
        }
        const correctionDeltaByExecutionId = new Map<string, bigint>();
        const latestCorrectedPaidAtByExecutionId = new Map<string, { paidAt: Date; sortKey: number }>();
        for (const correction of executionCorrections) {
          correctionDeltaByExecutionId.set(
            correction.paymentExecutionId,
            (correctionDeltaByExecutionId.get(correction.paymentExecutionId) ?? 0n) + correction.amountDeltaCents
          );
          const correctedPaidAt = (correction as { correctedPaidAt?: Date | null }).correctedPaidAt;
          if (correctedPaidAt instanceof Date && !Number.isNaN(correctedPaidAt.getTime())) {
            const confirmedAt = (correction as { confirmedAt?: Date | null }).confirmedAt;
            const createdAt = (correction as { createdAt?: Date | null }).createdAt;
            const sortKey =
              confirmedAt instanceof Date
                ? confirmedAt.getTime()
                : createdAt instanceof Date
                  ? createdAt.getTime()
                  : 0;
            const prev = latestCorrectedPaidAtByExecutionId.get(correction.paymentExecutionId);
            if (!prev || sortKey >= prev.sortKey) {
              latestCorrectedPaidAtByExecutionId.set(correction.paymentExecutionId, {
                paidAt: correctedPaidAt,
                sortKey
              });
            }
          }
        }
        const supplementaryVoucherExecutionIds = new Set(
          supplementaryVouchers
            .filter((v) => Boolean(v.fileId))
            .map((v) => v.executionId)
        );
        const zeroCashOffsetExecutionIds = new Set(
          outboundLoanOffsets
            .filter((offset) => offset.cashPaidCents === 0n)
            .map((offset) => offset.paymentExecutionId)
        );
        for (const e of executions) { const r = requestById.get(e.paymentRequestId); if (!r || !r.contractId || !r.contractVersionId) continue;
          const row = normal(r.contractId, r.contractVersionId, e.id); if (!row || row.relationship === "upward") continue;
          const netCents =
            e.amountCents +
            (correctionDeltaByExecutionId.get(e.id) ?? 0n) -
            (refundByExecutionId.get(e.id) ?? 0n);
          // B8：100% 全额退款或负向冲减至净实付 <= 0 的执行行不再输出 ¥0.00 行虚增实付笔数。
          if (netCents <= 0n) continue;
          // B6：若存在已确认的实付日期更正，以最新已确认 correctedPaidAt 作为实际付款日期参与基准日/区间筛选与展示。
          const effectivePaidAt = latestCorrectedPaidAtByExecutionId.get(e.id)?.paidAt ?? e.paidAt;
          const isZeroCashOffset = zeroCashOffsetExecutionIds.has(e.id);
          const hasVoucher = Boolean(e.voucherFileId) || supplementaryVoucherExecutionIds.has(e.id);
          const voucherStatus: PaymentLedgerVoucherStatus = isZeroCashOffset
            ? "exempt"
            : hasVoucher
              ? "uploaded"
              : "pending";
          const voucherStatusLabel = isZeroCashOffset
            ? "抵扣免凭证"
            : hasVoucher
              ? "已传凭证"
              : "待补凭证";
          const payerCompanyId=e.payerAttestation?.holderCompanyEntityId??e.companyEntityIdSnapshot,payerCompanyName=e.payerAttestation?.holderNameSnapshot??e.companyEntityNameSnapshot;
          if(payerCompanyId&&payerCompanyName)involvedCompanies.set(payerCompanyId,payerCompanyName);
          pushRow({ ...row, paymentRequestId: r.id, sourceMode: "company_execution", voucherStatus, voucherStatusLabel, reference: r.code, involvedCompanyIds:[row.companyEntityId,e.payerAttestation?.holderCompanyEntityId??e.companyEntityIdSnapshot].filter((id):id is string=>!!id), actualPayer: e.payerAttestation?.holderNameSnapshot ?? (e.paymentSubjectType === "affiliate" ? frozenBySource.get(`payment_execution:${e.id}`)?.affiliateNameSnapshot ?? versionById.get(r.contractVersionId)?.affiliateNameSnapshot ?? "待核对施工企业" : e.companyEntityNameSnapshot), amountCents: netCents.toString(),
            occurredAt: effectivePaidAt.toISOString(), createdAt: toIsoTimestamp(e.createdAt) ?? effectivePaidAt.toISOString(), accountingEffect: "实际资金流出及核销；不再次确认成本", detailPath: `/付款管理/${encodeURIComponent(r.id)}` }, e.executedByUserId); }
        for (const conversion of convertedTempAdvances) {
          const row = normal(conversion.contractId, conversion.contractVersionId, `temp-advance-conversion:${conversion.id}`);
          if (!row || row.relationship === "upward") continue;
          const payerCompanyId = conversion.advance.payerCompanyEntityId;
          const payerCompanyName = conversion.advance.payerCompanyNameSnapshot;
          if (payerCompanyId && payerCompanyName) involvedCompanies.set(payerCompanyId, payerCompanyName);
          const paidAt = conversion.advance.executions[0]?.paidAt ?? conversion.convertedAt;
          pushRow({
            ...row,
            sourceMode: "temp_advance_conversion",
            voucherStatus: "uploaded",
            voucherStatusLabel: "暂付转挂留存",
            reference: conversion.advance.code,
            involvedCompanyIds: [row.companyEntityId, payerCompanyId].filter((id): id is string => !!id),
            actualPayer: payerCompanyName || row.signingParty,
            amountCents: conversion.amountCents.toString(),
            occurredAt: paidAt.toISOString(),
            createdAt: toIsoTimestamp(conversion.convertedAt) ?? paidAt.toISOString(),
            accountingEffect: "待补合同暂付款转挂（预付款）；不再次确认成本",
            detailPath: `/待补合同暂付款/${encodeURIComponent(conversion.temporaryAdvanceId)}`
          }, conversion.advance.applicantUserId ?? conversion.convertedByUserId);
        }
        for (const s of payments) {
          const hasEvidence = Boolean(s.evidenceFileId);
          pushRow({ ...base(s.projectId, s.id, legacyInternal.has(s.contractLedgerId) ? "unclassified" : "outside"),
            paymentRequestId: s.paymentRequestId ?? null,
            sourceMode: "affiliate_payment",
            voucherStatus: hasEvidence ? "uploaded" : "not_applicable",
            voucherStatusLabel: hasEvidence ? "已传凭证" : "按登记依据",
            reference: s.externalPaymentReference ?? externalByLedger.get(s.contractLedgerId)?.externalContractReference ?? "施工企业付款",
            name: s.description?.trim() || externalByLedger.get(s.contractLedgerId)?.externalContractReference || "施工企业实际付款",
            signingParty: s.affiliateNameSnapshot, counterparty: s.counterpartyName, actualPayer: s.affiliateNameSnapshot,
            amountCents: signed(s.amountCents, s.effectDirection), occurredAt: s.paidAt.toISOString(), createdAt: toIsoTimestamp(s.createdAt) ?? s.paidAt.toISOString(),
            detailPath: s.paymentRequestId
              ? `/付款管理/${encodeURIComponent(s.paymentRequestId)}`
              : canOpenProjectOverview(s.projectId)
                ? `/项目经营?projectId=${encodeURIComponent(s.projectId)}&tab=affiliate-business`
                : "",
            accountingEffect: "施工企业实际付款及核销；不再次确认成本" }, s.recordedByUserId);
        }
      } else {
        const [bankReceipts, matches, receipts] = await Promise.all([
          tx.operatingFact.findMany({where:{...scope,sourceType:"fund_execution",direction:"inflow",status:"confirmed",occurredAt:{lte:cutoff},impacts:{some:{impactKind:"company_project_funds_increase",direction:"increase"}}},include:{impacts:true},take:MAX_ROWS+1}),
          tx.upwardReceiptMatch.findMany({where:{...scope,status:"confirmed",occurredAt:{lte:cutoff}}}),
          tx.projectUpstreamFundFact.findMany({ where: { ...scope, status: "confirmed", factType: { in: ["owner_payment_to_affiliate", "owner_payment_to_company", "affiliate_remittance_to_company"] } }, take: MAX_ROWS + 1 })
        ]);
        assertBounded(bankReceipts, receipts);
        const matchesByReceiptFactId = new Map<string, typeof matches>();
        for (const m of matches) {
          const list = matchesByReceiptFactId.get(m.receiptFactId);
          if (list) list.push(m);
          else matchesByReceiptFactId.set(m.receiptFactId, [m]);
        }
        for(const bank of bankReceipts){
          const bankMatches = matchesByReceiptFactId.get(bank.id) ?? [];
          const matched=bankMatches.reduce((sum,m)=>sum+(m.originalId?-m.amountCents:m.amountCents),0n);
          const frozen=bankMatches[0]?.frozenSource as {companyName?:string}|undefined;
          const bankIncreaseImpactId = bank.impacts.find(i=>i.impactKind==="company_project_funds_increase"&&i.direction==="increase")?.id;
          const reversalFacts = bankIncreaseImpactId
            ? await tx.operatingFact.findMany({
                where: {
                  projectId: bank.projectId,
                  sourceType: "fund_execution",
                  status: "confirmed",
                  occurredAt: { lte: cutoff },
                  impacts: {
                    some: {
                      impactKind: { in: ["company_project_funds_increase", "company_project_funds_decrease"] },
                      direction: "decrease",
                      impactSnapshot: {
                        path: ["originalOperatingImpactEntryId"],
                        equals: bankIncreaseImpactId
                      }
                    }
                  }
                },
                include: { impacts: true }
              })
            : [];
          const reversed = reversalFacts
            .flatMap((f) => f.impacts)
            .filter(
              (i) =>
                (i.impactKind === "company_project_funds_increase" ||
                  i.impactKind === "company_project_funds_decrease") &&
                i.direction === "decrease"
            )
            .reduce((sum, i) => sum + requireLegacyOperatingCents(i), 0n);
          const available=requireLegacyOperatingCents(bank)-reversed;
          for(const [relationship,value] of [["upward",matched],["unclassified",available-matched]] as const){
            if(value===0n)continue;
            pushRow({...base(bank.projectId,`${bank.id}:${relationship}`,relationship),reference:"银行实际到账",name:"公司项目到账",signingParty:bank.affiliateNameSnapshot??"待核对拨款方",counterparty:frozen?.companyName??"到账账户所属公司",companyEntityId:bank.payeeSubjectId,actualPayer:bank.affiliateNameSnapshot,amountCents:value.toString(),occurredAt:bank.occurredAt.toISOString(),createdAt:toIsoTimestamp(bank.recordedAt)??bank.occurredAt.toISOString(),accountingEffect:relationship==="upward"?"原到账已匹配对上应收；不重复确认现金或收入":"原实际到账待匹配；保留资金，不假定合同或确认收入",detailPath:`/项目经营?projectId=${encodeURIComponent(bank.projectId)}`});
          }
        }
        for (const r of receipts) {
          const isOwnerDirect = r.factType === "owner_payment_to_company";
          const isOwnerReceipt = r.factType === "owner_payment_to_affiliate" || isOwnerDirect;
          pushRow({ ...base(r.projectId, r.id, isOwnerReceipt ? "owner" : "upward"),
            reference: r.description ?? "收款登记",
            name: isOwnerDirect ? "业主直接到账" : "实际到账",
            signingParty: r.affiliateNameSnapshot,
            counterparty: r.counterpartyName,
            companyEntityId: r.companyEntityId,
            actualPayer: isOwnerReceipt ? r.counterpartyName : r.affiliateNameSnapshot,
            amountCents: signed(r.amountCents, r.effectDirection),
            occurredAt: r.occurredAt.toISOString(),
            createdAt: toIsoTimestamp(r.createdAt) ?? r.occurredAt.toISOString(),
            accountingEffect: isOwnerDirect
              ? "业主直接付款至我方总包公司，计入项目可用资金，到账不等于确认收入"
              : r.factType === "owner_payment_to_affiliate"
                ? "业主实际付款，到账不等于确认收入"
                : "施工企业向我方拨款，项目内部资金移动" }, r.recordedByUserId);
        }
      }
      if (section === "payments") {
        const proxy = await tx.contractProxyExecution.findMany({where:{...scope,status:"confirmed",occurredAt:{lte:cutoff}},take:MAX_ROWS+1});assertBounded(proxy);
        for(const p of proxy){
          const frozen=p.frozenSource as unknown as {contractRelationship:"inside"|"outside";reference:string;counterparty:string;companyEntityId:string|null;debtor:{kind:string;id:string;name:string};actualPayer:{kind:string;id:string;name:string};payee:{kind:string;id:string;name:string}};
          const involved=[frozen.debtor,frozen.actualPayer].filter(p=>p.kind==="participating_company");for(const party of involved)involvedCompanies.set(party.id,party.name);
          const hasEvidence = Boolean(p.evidenceFileId);
          const row: ContractRelationshipLedgerRow={...base(p.projectId,p.id,frozen.contractRelationship),paymentRequestId:p.paymentRequestId??null,sourceMode:"proxy_execution",voucherStatus:hasEvidence?"uploaded":"pending",voucherStatusLabel:hasEvidence?"已传凭证":"待补凭证",involvedCompanyIds:involved.map(p=>p.id),reference:frozen.reference,name:frozen.reference,signingParty:frozen.debtor.name,counterparty:frozen.counterparty,companyEntityId:frozen.companyEntityId,actualPayer:p.entryKind==="repayment"?frozen.debtor.name:p.entryKind==="refund"?frozen.payee.name:frozen.actualPayer.name,amountCents:(p.entryKind==="refund"?-p.amountCents:p.amountCents).toString(),occurredAt:p.occurredAt.toISOString(),createdAt:toIsoTimestamp(p.createdAt)??p.occurredAt.toISOString(),accountingEffect:p.entryKind==="repayment"?"归还代付往来；不再核销下游欠款、不增加成本":p.entryKind==="refund"?"退款恢复应付和资金，冲回代付往来；不是收入":"代付核销原下游应付一次，形成主体往来；不改变原合同分类",detailPath:p.paymentRequestId?`/付款管理/${encodeURIComponent(p.paymentRequestId)}`:canOpenProjectOverview(p.projectId)?`/项目经营?projectId=${encodeURIComponent(p.projectId)}&tab=affiliate-business`:""};
          // 主体间归还单列说明，不加进对外下游实付小计。
          if(p.entryKind==="repayment") {row.amountLabel="主体间归还（不计对外付款）";row.amountCents="0";row.documentAmountCents=p.amountCents.toString();}
          pushRow(row, p.recordedByUserId);
        }
      }
      if (section === "contracts") {
        const reviews = await tx.contractEconomicReview.findMany({ where: { ...scope, status: "confirmed", confirmedAt: { lte: cutoff } } });
        for (const row of rows) {
          const version = versionById.get(row.id);
          const ext = externalById.get(row.id);
          const ref = version ? `contract:${version.contractId}` : ext ? `affiliate:${ext.ledgerId}` : null;
          if (!ref || (row.amountCents === null && row.amountYuan === undefined)) continue;
          const externalVersion=ext?`${ext.id}:${ext.documentVersion}:${(externalFactsByLedger.get(ext.ledgerId) ?? []).filter(a=>a.id!==ext.id&&a.status==="confirmed"&&a.signedAt<=cutoff).map(a=>a.id).sort().join(",")}`:null;
          const applicable=reviews.filter(r=>reviewAppliesToVersion(r,ref,version?`${version.id}:${version.documentContentRevision}`:externalVersion!));
          const excludedUnits = latestEconomicReviews(applicable).reduce((sum, r) => sum + (scaledYuan4(excludedAmountYuan(r, ref)) ?? 0n), 0n);
          if (excludedUnits > 0n) {
            const currentUnits =
              row.amountCents !== null
                ? BigInt(row.amountCents) * 100n
                : scaledYuan4(row.amountYuan);
            if (currentUnits !== null) {
              if (row.amountYuan !== undefined) {
                row.documentAmountYuan = row.documentAmountYuan ?? row.amountYuan;
                row.documentAmountCents =
                  row.documentAmountCents ?? roundUnits4ToCents(currentUnits).toString();
              } else if (row.amountCents !== null) {
                row.documentAmountCents = row.documentAmountCents ?? row.amountCents;
              }
              const nextUnits = currentUnits - excludedUnits;
              if (nextUnits % 100n === 0n) {
                row.amountCents = (nextUnits / 100n).toString();
                delete row.amountYuan;
              } else {
                row.amountCents = null;
                row.amountYuan = formatYuan4(nextUnits);
              }
            }
            row.accountingEffect = "按已确认履约复核排除重复范围；保留原文书金额，仅未覆盖部分可独立结算";
          }
        }
      }
      const initiatorUserIds = [
        ...new Set(
          rows
            .map((row) => initiatorUserIdByRow.get(row))
            .filter((id): id is string => typeof id === "string" && id.length > 0)
        )
      ];
      const initiatorUsers =
        initiatorUserIds.length > 0 && typeof tx.user?.findMany === "function"
          ? await tx.user.findMany({
              where: { id: { in: initiatorUserIds } },
              select: { id: true, name: true }
            })
          : [];
      const initiatorNameById = new Map(initiatorUsers.map((user) => [user.id, user.name]));
      for (const row of rows) {
        const userId = initiatorUserIdByRow.get(row);
        row.initiatorName = userId ? (initiatorNameById.get(userId) ?? null) : null;
        if (!row.createdAt) {
          row.createdAt = row.occurredAt || null;
        }
      }
      const companies = [...new Map(rows.filter((r) => r.companyEntityId).map((r) => [r.companyEntityId!, {
        id: r.companyEntityId!,
        name: involvedCompanies.get(r.companyEntityId!) ?? (r.relationship === "upward" ? r.counterparty : r.signingParty)
      }])).values()];
      const companyIds = new Set(companies.map(c => c.id));
      for(const [id,name] of involvedCompanies)if(!companyIds.has(id)){companyIds.add(id);companies.push({id,name});}
      rows = rows.filter((r) => {
        const occurredTime = new Date(r.occurredAt);
        if (occurredTime > cutoff) return false;
        if (fromBoundary && occurredTime < fromBoundary) return false;
        if (toBoundary && occurredTime > toBoundary) return false;
        if (query.relationship && r.relationship !== query.relationship) return false;
        if (query.sourceMode && r.sourceMode !== query.sourceMode) return false;
        if (query.companyEntityId && !(r.companyEntityId === query.companyEntityId || r.involvedCompanyIds?.includes(query.companyEntityId))) {
          return false;
        }
        if (keyword) {
          const haystack = [r.reference, r.name, r.projectName, r.signingParty, r.counterparty, r.initiatorName]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          if (!haystack.includes(keyword)) return false;
        }
        return true;
      });
      const sortMode = query.sort?.trim() ?? "";
      const rowSortUnits = (row: ContractRelationshipLedgerRow): bigint | null => {
        if (row.amountYuan !== undefined) return scaledYuan4(row.amountYuan);
        if (row.amountCents !== null) return BigInt(row.amountCents) * 100n;
        return null;
      };
      const rowCreatedKey = (row: ContractRelationshipLedgerRow): string => row.createdAt ?? row.occurredAt;
      if (sortMode === "createdAt:asc") {
        rows.sort((a, b) => rowCreatedKey(a).localeCompare(rowCreatedKey(b)) || a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id));
      } else if (sortMode === "createdAt:desc") {
        rows.sort((a, b) => rowCreatedKey(b).localeCompare(rowCreatedKey(a)) || b.occurredAt.localeCompare(a.occurredAt) || a.id.localeCompare(b.id));
      } else if (sortMode === "reference:asc" || sortMode === "contractNo:asc" || sortMode === "code:asc") {
        rows.sort((a, b) => a.reference.localeCompare(b.reference, "zh-CN") || a.id.localeCompare(b.id));
      } else if (sortMode === "reference:desc" || sortMode === "contractNo:desc" || sortMode === "code:desc") {
        rows.sort((a, b) => b.reference.localeCompare(a.reference, "zh-CN") || a.id.localeCompare(b.id));
      } else if (sortMode === "occurredAt:asc" || sortMode === "confirmedAt:asc") {
        rows.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id));
      } else if (sortMode === "occurredAt:desc" || sortMode === "confirmedAt:desc") {
        rows.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || a.id.localeCompare(b.id));
      } else if (sortMode === "project:asc") {
        rows.sort((a, b) => a.projectName.localeCompare(b.projectName, "zh-CN") || b.occurredAt.localeCompare(a.occurredAt) || a.id.localeCompare(b.id));
      } else if (sortMode === "project:desc") {
        rows.sort((a, b) => b.projectName.localeCompare(a.projectName, "zh-CN") || b.occurredAt.localeCompare(a.occurredAt) || a.id.localeCompare(b.id));
      } else if (sortMode === "amount:desc" || sortMode === "amountYuan:desc") {
        rows.sort((a, b) => {
          const av = rowSortUnits(a);
          const bv = rowSortUnits(b);
          if (av === null && bv === null) return b.occurredAt.localeCompare(a.occurredAt);
          if (av === null) return 1;
          if (bv === null) return -1;
          return bv > av ? 1 : bv < av ? -1 : b.occurredAt.localeCompare(a.occurredAt);
        });
      } else if (sortMode === "amount:asc" || sortMode === "amountYuan:asc") {
        rows.sort((a, b) => {
          const av = rowSortUnits(a);
          const bv = rowSortUnits(b);
          if (av === null && bv === null) return b.occurredAt.localeCompare(a.occurredAt);
          if (av === null) return 1;
          if (bv === null) return -1;
          return av > bv ? 1 : av < bv ? -1 : b.occurredAt.localeCompare(a.occurredAt);
        });
      } else {
        rows.sort((a, b) => rowCreatedKey(b).localeCompare(rowCreatedKey(a)) || b.occurredAt.localeCompare(a.occurredAt) || a.id.localeCompare(b.id));
      }
      return { ...summarizeRelationshipLedger(rows, section), asOf: businessDate, companies };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30000 });
  }
}
function signed(amount: bigint, direction: string) { return (direction === "decrease" ? -amount : amount).toString(); }
function toIsoTimestamp(value: Date | string | null | undefined): string | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === "string" && value.trim()) return value.trim();
  return null;
}
function isSimpleTakeoverDraft(draftData: Prisma.JsonValue | null | undefined): boolean {
  if (!draftData || typeof draftData !== "object" || Array.isArray(draftData)) {
    return false;
  }
  const simple = (draftData as Record<string, unknown>).simpleTakeover;
  return Boolean(
    simple &&
    typeof simple === "object" &&
    !Array.isArray(simple) &&
    (simple as Record<string, unknown>).entry === "simple_takeover"
  );
}
function scaledYuan4(value: Prisma.Decimal | string | number | null | undefined): bigint | null {
  if (value === null || value === undefined) return null;
  const normalized = normalizeBusinessAmount(value.toString(), { allowNegative: true });
  if (normalized === null) return null;
  return BigInt(normalized.replace(".", ""));
}
function formatYuan4(units: bigint): string {
  const abs = units < 0n ? -units : units;
  return `${units < 0n ? "-" : ""}${abs / 10000n}.${String(abs % 10000n).padStart(4, "0")}`;
}
function roundUnits4ToCents(units: bigint): bigint {
  return units >= 0n ? (units + 50n) / 100n : -((-units + 50n) / 100n);
}
async function readSignedChangeNetDeltaUnitsByVersion(
  tx: Prisma.TransactionClient,
  targets: ReadonlyArray<{ versionId: string; contractId: string; projectId: string }>,
  cutoff: Date
): Promise<Map<string, bigint>> {
  const totals = new Map<string, bigint>();
  if (!targets.length) return totals;
  const targetByVersionId = new Map(targets.map((target) => [target.versionId, target]));
  const signedChangeClient = (
    tx as unknown as {
      contractSignedChange?: {
        findMany?: (args: {
          where: {
            baseVersionId: { in: string[] };
            status: "approved";
            reviewedAt: { not: null; lte: Date };
          };
          select: {
            contractId: true;
            baseVersionId: true;
            status: true;
            amountDeltaYuan: true;
            reviewedAt: true;
          };
        }) => Promise<Array<{
          contractId?: string;
          baseVersionId: string;
          status?: string;
          amountDeltaYuan: Prisma.Decimal | string | number;
          reviewedAt: Date | string | null;
        }>>;
      };
    }
  ).contractSignedChange;

  let rows: Array<{
    contractId?: string;
    baseVersionId: string;
    status?: string;
    amountDeltaYuan: Prisma.Decimal | string | number;
    reviewedAt: Date | string | null;
  }> = [];

  if (typeof signedChangeClient?.findMany === "function") {
    try {
      rows = await signedChangeClient.findMany({
        where: {
          baseVersionId: { in: targets.map((target) => target.versionId) },
          status: "approved",
          reviewedAt: { not: null, lte: cutoff }
        },
        select: {
          contractId: true,
          baseVersionId: true,
          status: true,
          amountDeltaYuan: true,
          reviewedAt: true
        }
      });
    } catch (error) {
      const isPermissionDenied =
        (error instanceof Prisma.PrismaClientKnownRequestError && error.meta?.code === "42501") ||
        String(error instanceof Error ? error.message : error).includes("42501");
      if (!isPermissionDenied || typeof tx.$queryRaw !== "function") throw error;
      rows = [];
      for (const target of targets) {
        if (!target.projectId) continue;
        const listed = await tx.$queryRaw<Array<{
          baseVersionId: string;
          status: string;
          amountDeltaYuan: Prisma.Decimal | string | number;
          reviewedAt: Date | string | null;
        }>>`
          SELECT * FROM public.jg_list_contract_signed_changes_v1(${target.versionId}::text, ${target.projectId}::text, ${target.contractId}::text)
        `;
        for (const item of listed ?? []) {
          rows.push({ ...item, contractId: target.contractId });
        }
      }
    }
  } else {
    return totals;
  }

  for (const row of rows ?? []) {
    const target = targetByVersionId.get(row.baseVersionId);
    if (!target) continue;
    if (row.contractId !== undefined && row.contractId !== target.contractId) continue;
    if (row.status !== undefined && row.status !== "approved") continue;
    if (!row.reviewedAt) continue;
    const reviewedAt = row.reviewedAt instanceof Date ? row.reviewedAt : new Date(row.reviewedAt);
    if (Number.isNaN(reviewedAt.getTime()) || reviewedAt.getTime() > cutoff.getTime()) continue;
    const deltaUnits = scaledYuan4(row.amountDeltaYuan);
    if (deltaUnits === null || deltaUnits === 0n) continue;
    totals.set(row.baseVersionId, (totals.get(row.baseVersionId) ?? 0n) + deltaUnits);
  }
  return totals;
}
function assertBounded(...groups: unknown[][]) { if (groups.some((g) => g.length > MAX_ROWS)) throw new BadRequestException("台账范围过大，请选择具体项目；本次未返回不完整合计"); }
export function summarizeRelationshipLedger(rows: ContractRelationshipLedgerRow[], section: ContractLedgerSection): ContractRelationshipLedger {
  const groups = new Map<ContractRelationship, {
    relationship: ContractRelationship; label: string; knownAmountCents: bigint; preciseUnits: bigint; hasPrecise: boolean; unknownAmountCount: number; count: number;
  }>();
  for (const row of rows) {
    const group = groups.get(row.relationship) ?? {
      relationship: row.relationship, label: row.relationshipLabel, knownAmountCents: 0n, preciseUnits: 0n, hasPrecise: false, unknownAmountCount: 0, count: 0
    };
    group.count += 1;
    if (row.amountCents !== null) group.knownAmountCents += BigInt(row.amountCents);
    if (row.amountYuan !== undefined) {
      const units = scaledYuan4(row.amountYuan);
      if (units !== null) {
        group.hasPrecise = true;
        group.preciseUnits += units;
      } else if (row.amountCents === null) {
        group.unknownAmountCount += 1;
      } else {
        group.preciseUnits += BigInt(row.amountCents) * 100n;
      }
    } else if (row.amountCents === null) {
      group.unknownAmountCount += 1;
    } else {
      group.preciseUnits += BigInt(row.amountCents) * 100n;
    }
    groups.set(row.relationship, group);
  }
  const groupsInOrder = [...groups.values()].sort((a, b) =>
    Object.keys(CONTRACT_RELATIONSHIP_LABELS).indexOf(a.relationship) - Object.keys(CONTRACT_RELATIONSHIP_LABELS).indexOf(b.relationship));
  const totals = groupsInOrder.map(({ preciseUnits, hasPrecise, knownAmountCents, ...group }) => {
    const reconciledKnownAmountCents = hasPrecise
      ? roundUnits4ToCents(preciseUnits)
      : knownAmountCents;
    return { ...group, knownAmountCents: reconciledKnownAmountCents.toString(),
      ...(hasPrecise ? { knownAmountYuan: formatYuan4(preciseUnits) } : {}) };
  });
  return { readAt: new Date().toISOString(), rows, totals,
    notice: `按完整授权范围分项汇总${section === "contracts" ? "已确认/生效合同" : "已确认事实"}。对上、业主与下游分别列示，不相加；缺失金额不作为零。办理中的单据请查看下方原业务台账。` };
}

async function readSignedSettlements(
  tx: Prisma.TransactionClient, actor: string, projectIds: string[], cutoff: Date
) {
  const unavailable = "最新已确认结算台账暂不可用";
  const key = signedReadWitnessKey(unavailable);
  const projects = JSON.stringify([...projectIds].sort());
  const asOf = cutoff.toISOString();
  const { database, role, xid, backend, expires } = await fundBalanceWitnessBinding(tx);
  // The witness carries the project scope resolved by the ledger's ordinary role rules above.
  const proof = signFundBalanceWitness(key, [
    "signed_settlement_relationship_ledger_v1", database, role, xid, backend, expires, projects, actor, asOf
  ]);
  try {
    const [result] = await tx.$queryRaw<Array<{ rows: SignedSettlementLedgerRow[] }>>`
      SELECT public.jg_read_signed_settlement_relationship_ledger_v1(
        ${projects}, ${actor}, ${asOf}, ${expires}, ${proof}
      ) AS rows
    `;
    return result.rows;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010" &&
        ["42501", "42883"].includes(String(error.meta?.code))) {
      throw new ServiceUnavailableException(unavailable);
    }
    throw error;
  }
}
