import { Prisma } from "@prisma/client";
import type { RoleKey } from "@jiangkong/shared-domain";
import {
  HISTORICAL_EXPENSE_SCENE_KEY,
  fingerprint,
  isHistoricalExpenseTakeoverBatch
} from "../common/takeover-record.utils";
// Read-only adapters for existing domain state machines; never creates or advances a workflow.
type Db = Prisma.TransactionClient;
type Row = Record<string, unknown>;
type Model = {
  findUnique(args: unknown): Promise<Row | null>;
  findMany(args: unknown): Promise<Row[]>;
};
export interface IndependentReviewNode {
  name: string;
  roleKeys: RoleKey[];
  scope: "project" | "global" | "global_or_project";
  selectedUserIds?: string[];
  excludeUserIds?: string[];
  mode?: "any" | "all";
  historyActions?: readonly string[];
  status: "已通过" | "处理中" | "未开始" | "已驳回" | "未执行";
}
export interface IndependentReviewSubject {
  id: string;
  kind: string;
  title: string;
  businessCode: string;
  projectId: string | null;
  applicantUserId: string;
  handlerUserIds?: string[];
  applicantName?: string;
  handlerName?: string | null;
  summary?: string | null;
  targetPath?: string | null;
  amountCents?: bigint | null;
  payerName?: string | null;
  payeeName?: string | null;
  submittedAt?: Date | null;
  revision?: number | null;
  requiresActiveProject?: boolean;
  participantIds: string[];
  createdAt: Date;
  updatedAt: Date;
  status: "in_progress" | "approved" | "rejected" | "cancelled";
  currentNodeIndex: number;
  nodes: IndependentReviewNode[];
  history: Array<{
    actorUserId: string;
    action: string;
    comment: string | null;
    createdAt: Date;
    nodeIndex?: number;
  }>;
  lockTargets: Array<{
    table: string;
    id: string;
  }>;
}
export interface IndependentReviewSource {
  kind: string;
  title: string;
  listIds(db: Db, cursor?: string, take?: number): Promise<string[]>;
  /** Return newest IDs ordered by timestamp DESC, id DESC for merge-sorted listing. */
  listRecentIds?(db: Db, take?: number, before?: { updatedAt: Date; id?: string }): Promise<string[]>;
  /** Whether listRecentIds can safely push `updatedAt <= before.updatedAt` into SQL. */
  supportsUpdatedAtPushdown?: boolean;
  /** Exclude from unfiltered merged Approval Center list when a legacy source already lists the same record. */
  excludeFromMergedList?: boolean;
  /** Restrict overdue SMS sweeps to specific currentNodeIndex values to avoid duplicating legacy overdue triggers. */
  overdueNodeIndexes?: readonly number[];
  /** Narrow SQL filter returning ONLY potentially active/pending review IDs for overdue sweeps. */
  listActiveIds?(db: Db, cursor?: string, take?: number): Promise<string[]>;
  load(db: Db, id: string): Promise<IndependentReviewSubject | null>;
}
const model = (db: Db, name: string): Partial<Model> | undefined =>
  (db as unknown as Record<string, Partial<Model> | undefined>)[name];
const get = (db: Db, name: string, id: string): Promise<Row | null> => {
  const delegate = model(db, name);
  return typeof delegate?.findUnique === "function" ? delegate.findUnique({ where: { id } }) : Promise.resolve(null);
};
const findUniqueWhere = (db: Db, name: string, where: Row): Promise<Row | null> => {
  const delegate = model(db, name);
  return typeof delegate?.findUnique === "function" ? delegate.findUnique({ where }) : Promise.resolve(null);
};
const many = (db: Db, name: string, where: Row, orderBy: Row = { createdAt: "asc" }): Promise<Row[]> => {
  const delegate = model(db, name);
  return typeof delegate?.findMany === "function" ? delegate.findMany({ where, orderBy }) : Promise.resolve([]);
};
const str = (row: Row, key: string) => typeof row[key] === "string" ? row[key] as string : "";
const date = (row: Row, key: string): Date | null => row[key] instanceof Date ? row[key] as Date : null;
const firstText = (row: Row, keys: readonly string[]): string | null => {
  for (const key of keys) {
    const val = str(row, key).trim();
    if (val) return val;
  }
  return null;
};
const extractTransferPartyName = (frozenParties: unknown, side: "source" | "destination"): string | null => {
  if (!frozenParties || typeof frozenParties !== "object" || Array.isArray(frozenParties)) return null;
  const parties = frozenParties as Row;
  const nested = side === "source"
    ? (parties.sourceCompany ?? parties.source ?? parties.fromCompany)
    : (parties.destinationCompany ?? parties.destination ?? parties.toCompany);
  const nestedRow = nested && typeof nested === "object" && !Array.isArray(nested) ? (nested as Row) : {};
  const directKeys = side === "source"
    ? ["sourceCompanyName", "fromCompanyName"]
    : ["destinationCompanyName", "toCompanyName"];
  return str(nestedRow, "name").trim() || firstText(parties, directKeys);
};
const contractPartyAName = (contract: Row | null, version?: Row | null): string | null => {
  const signingType = version ? str(version, "signingSubjectType") : "";
  if (signingType === "affiliate" || signingType === "upward") {
    return (
      (version ? str(version, "affiliateNameSnapshot").trim() : "") ||
      (contract ? str(contract, "companyEntityName").trim() : "") ||
      (version ? str(version, "companyEntityNameSnapshot").trim() : "") ||
      null
    );
  }
  return (
    (contract ? str(contract, "companyEntityName").trim() : "") ||
    (version ? str(version, "companyEntityNameSnapshot").trim() : "") ||
    null
  );
};
const resolveContractPartyVersion = async (
  db: Db,
  contractId: string,
  versionId?: string
): Promise<Row | null> => {
  if (versionId) {
    const direct = await get(db, "contractVersion", versionId);
    if (direct) return direct;
  }
  if (!contractId) return null;
  const versions = await many(db, "contractVersion", { contractId });
  if (!versions.length) return null;
  const effective = versions
    .filter((v) => str(v, "status") === "effective")
    .sort((a, b) => Number(b.versionNo ?? 0) - Number(a.versionNo ?? 0));
  if (effective.length) return effective[0]!;
  return [...versions].sort((a, b) => Number(b.versionNo ?? 0) - Number(a.versionNo ?? 0))[0]!;
};
const extractRowAmountCents = (row: Row): bigint | null => {
  for (const key of [
    "amountCents",
    "requestedAmountCents",
    "settlementAmountCents",
    "approvedAmountCents",
    "deltaAmountCents",
    "correctedTotalAmountCents",
    "attributedAmountCents"
  ]) {
    const value = row[key];
    if (typeof value === "bigint") return value;
    if (typeof value === "number" && Number.isInteger(value)) return BigInt(value);
    if (typeof value === "string" && /^-?\d+$/u.test(value.trim())) return BigInt(value.trim());
  }
  for (const key of ["amountYuan", "amountDeltaYuan", "requestedYuan", "balanceYuan", "confirmedYuan"]) {
    const value = row[key];
    if (value !== null && value !== undefined) {
      try {
        const raw = String(value).trim();
        if (raw) {
          return BigInt(
            new Prisma.Decimal(raw)
              .mul(100)
              .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
              .toFixed(0)
          );
        }
      } catch {
        // ignore invalid decimal values
      }
    }
  }
  return null;
};
const extractRowRevision = (row: Row): number | null => {
  for (const key of ["revision", "currentRevisionNo", "revisionNo", "draftRevision", "currentVersionNo"]) {
    const value = row[key];
    if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
      return value;
    }
  }
  return null;
};
const people = (...ids: Array<string | null | undefined>) => [...new Set(ids.filter((id): id is string => Boolean(id)))];
const newest = (row: Row) => ["updatedAt", "withdrawnAt", "abandonedAt", "reviewedAt", "confirmedAt", "approvedAt", "requestedAt", "submittedAt", "createdAt"].map(k => date(row, k)).filter((d): d is Date => Boolean(d)).sort((a, b) => b.getTime() - a.getTime())[0] ?? new Date(0);
const MODEL_ORDER_FIELD: Partial<Record<string, "createdAt" | "requestedAt">> = {
  contractEconomicReview: "createdAt",
  contractBankVerificationRequest: "createdAt",
  contractProxyExecution: "createdAt",
  upwardContractAmountRevision: "createdAt",
  upwardReceiptMatch: "createdAt",
  contractTakeoverCorrection: "createdAt",
  registeredFundTransfer: "createdAt",
  companyTransferOriginalDebtCorrection: "requestedAt",
  contractSignedChange: "createdAt",
  publicCashHandover: "createdAt",
  companyHistoryExpenseBatch: "createdAt"
};
function event(row: Row, actor: string, at: string, action: string, comment?: string, nodeIndex?: number) {
  const actorUserId = str(row, actor);
  const createdAt = date(row, at);
  return actorUserId && createdAt
    ? [{
        actorUserId,
        action,
        createdAt,
        comment: comment ? str(row, comment) || null : null,
        ...(nodeIndex !== undefined ? { nodeIndex } : {})
      }]
    : [];
}
async function auditHistory(
  db: Db,
  businessType: string,
  businessId: string,
  actions: Record<string, string | { action: string; nodeIndex?: number }>
) {
  const rows = await many(db, "auditLog", { businessType, businessId, action: { in: Object.keys(actions) } });
  return rows.filter(row => str(row, "businessType") === businessType && str(row, "businessId") === businessId && Object.hasOwn(actions, str(row, "action"))).flatMap(row => {
    const metadata = row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata) ? row.metadata as Row : {};
    const spec = actions[str(row, "action")];
    const actionLabel = typeof spec === "string" ? spec : spec.action;
    const nodeIndex = typeof spec === "string" ? undefined : spec.nodeIndex;
    return event({ ...row, auditComment: str(metadata, "comment") || str(metadata, "reason") }, "actorUserId", "createdAt", actionLabel, "auditComment", nodeIndex);
  });
}
function mergeHistory(stored: IndependentReviewSubject["history"], audited: IndependentReviewSubject["history"]) {
  return [...stored.filter(event => !audited.some(audit => audit.actorUserId === event.actorUserId && audit.action === event.action)), ...audited].sort((a,b) => a.createdAt.getTime()-b.createdAt.getTime());
}
function one(row: Row, source: {
  kind: string;
  title: string;
  table: string;
}, input: {
  projectId: string | null;
  applicant: string;
  handlers?: string[];
  code: string;
  roles: RoleKey[];
  scope?: "project" | "global" | "global_or_project";
  selectedUserIds?: string[];
  pending: boolean;
  approved: boolean;
  cancelled?: boolean;
  participants?: string[];
  history?: IndependentReviewSubject["history"];
  exclude?: string[];
  summary?: string | null;
  targetPath?: string | null;
  amountCents?: bigint | null;
  payerName?: string | null;
  payeeName?: string | null;
  handlerName?: string | null;
  submittedAt?: Date | null;
  revision?: number | null;
}): IndependentReviewSubject {
  const cancelled = Boolean(input.cancelled) || ["cancelled", "voided", "abandoned", "reversed", "stopped", "revoked", "invalidated", "withdrawn", "superseded"].includes(str(row, "status"));
  const rejected = ["rejected", "returned", "needs_supplement", "disputed"].includes(str(row, "status")) || str(row, "takeoverStatus") === "needs_supplement";
  // A pending record blocked by stale coordinates is still waiting, never fabricated as rejected.
  const status = cancelled ? "cancelled" : input.pending ? "in_progress" : input.approved ? "approved" : rejected ? "rejected" : "in_progress";
  const createdAt = date(row, "createdAt") ?? date(row, "requestedAt") ?? date(row, "submittedAt") ?? newest(row);
  const submittedAt =
    input.submittedAt ??
    date(row, "submittedAt") ??
    date(row, "firstSubmittedAt") ??
    date(row, "requestedAt") ??
    createdAt;
  const derivedSummary =
    (typeof input.summary === "string" && input.summary.trim() ? input.summary.trim() : null) ??
    firstText(row, [
      "reason",
      "disputeSummary",
      "correctionReason",
      "contractName",
      "supplementName",
      "protocolNameSnapshot",
      "description",
      "summary",
      "note",
      "title",
      "periodLabel",
      "name"
    ]) ??
    (input.code && input.code !== source.title ? input.code : null);
  const derivedPayer =
    (typeof input.payerName === "string" && input.payerName.trim() ? input.payerName.trim() : null) ??
    firstText(row, [
      "payerCompanyNameSnapshot",
      "payerName",
      "actualPayerName",
      "paymentSubjectNameSnapshot",
      "companyEntityNameSnapshot",
      "companyNameSnapshot",
      "companyEntityName",
      "signingParty",
      "originalDebtorCompanyName",
      "linkedCompanyNameSnapshot",
      "accountNameSnapshot",
      "affiliateNameSnapshot"
    ]);
  const derivedPayee =
    (typeof input.payeeName === "string" && input.payeeName.trim() ? input.payeeName.trim() : null) ??
    firstText(row, [
      "payeeNameSnapshot",
      "payeeName",
      "counterpartyName",
      "counterparty",
      "borrowerNameSnapshot",
      "supplierNameSnapshot",
      "supplierName",
      "contributorName",
      "approvingPartyName",
      "companyNameSnapshot"
    ]);
  const derivedAmountCents =
    input.amountCents !== undefined ? input.amountCents : extractRowAmountCents(row);
  const derivedRevision =
    input.revision !== undefined ? input.revision : extractRowRevision(row);
  return {
    id: str(row, "id"), kind: source.kind, title: source.title, businessCode: input.code,
    projectId: input.projectId, applicantUserId: input.applicant, handlerUserIds: people(...(input.handlers ?? [])), participantIds: people(input.applicant, ...(input.participants ?? [])),
    summary: derivedSummary,
    targetPath: input.targetPath ?? null,
    amountCents: derivedAmountCents,
    payerName: derivedPayer,
    payeeName: derivedPayee,
    handlerName: input.handlerName ?? null,
    submittedAt,
    revision: derivedRevision,
    createdAt, updatedAt: newest(row), status, currentNodeIndex: status === "approved" ? 1 : 0,
    nodes: [
      {
        name: source.title, roleKeys: input.roles, scope: input.scope ?? "global_or_project",
        ...(input.selectedUserIds !== undefined ? { selectedUserIds: input.selectedUserIds } : {}),
        excludeUserIds: input.exclude,
        status: status === "cancelled" ? "未执行" : input.pending ? "处理中" : input.approved ? "已通过" : rejected ? "已驳回" : "未开始"
      }
    ],
    history: input.history ?? [], lockTargets: [{ table: source.table, id: str(row, "id") }]
  };
}
function source(kind: string, title: string, modelName: string, where: Row, loadRow: (db: Db, row: Row, identity: {
  kind: string;
  title: string;
  table: string;
}) => Promise<IndependentReviewSubject | null>, activeWhere?: Row | null, options?: {
  supportsUpdatedAtPushdown?: boolean;
  excludeFromMergedList?: boolean;
  overdueNodeIndexes?: readonly number[];
}): IndependentReviewSource {
  const identity = { kind, title, table: modelName[0].toUpperCase() + modelName.slice(1) };
  const orderField: "updatedAt" | "createdAt" | "requestedAt" = MODEL_ORDER_FIELD[modelName] ?? "updatedAt";
  const supportsUpdatedAtPushdown = options?.supportsUpdatedAtPushdown ?? (orderField === "updatedAt");
  const queryIds = async (db: Db, filter: Row, cursor?: string, take = 100) => {
    const delegate = model(db, modelName);
    if (typeof delegate?.findMany !== "function") return [];
    const rows = await delegate.findMany({
      where: filter, select: { id: true }, orderBy: { id: "asc" }, take,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {})
    });
    return rows.map(row => str(row, "id"));
  };
  const queryRecentIds = async (db: Db, take = 100, before?: { updatedAt: Date; id?: string }) => {
    const delegate = model(db, modelName);
    if (typeof delegate?.findMany !== "function") return [];
    let filter: Row = where;
    if (before && supportsUpdatedAtPushdown) {
      const boundary: Row = before.id
        ? { OR: [{ [orderField]: { lt: before.updatedAt } }, { [orderField]: before.updatedAt, id: { lt: before.id } }] }
        : { [orderField]: { lte: before.updatedAt } };
      filter = Object.keys(where).length ? { AND: [where, boundary] } : boundary;
    }
    const rows = await delegate.findMany({
      where: filter, select: { id: true }, orderBy: [{ [orderField]: "desc" }, { id: "desc" }], take
    });
    return rows.map(row => str(row, "id"));
  };
  return {
    kind, title, supportsUpdatedAtPushdown,
    ...(options?.excludeFromMergedList ? { excludeFromMergedList: true } : {}),
    ...(options?.overdueNodeIndexes ? { overdueNodeIndexes: options.overdueNodeIndexes } : {}),
    listIds(db, cursor, take = 100) {
      return queryIds(db, where, cursor, take);
    },
    listRecentIds(db, take = 100, before?: { updatedAt: Date; id?: string }) {
      return queryRecentIds(db, take, before);
    },
    listActiveIds(db, cursor, take = 100) {
      if (activeWhere === null) return Promise.resolve([]);
      return queryIds(db, activeWhere ?? where, cursor, take);
    },
    async load(db, id) { const row = await get(db, modelName, id); return row ? loadRow(db, row, identity) : null; }
  };
}
async function contractContext(db: Db, versionId: string) {
  const version = await get(db, "contractVersion", versionId);
  const contract = version ? await get(db, "contract", str(version, "contractId")) : null;
  if (!version || !contract)
    return null;
  const approvals = await many(db, "approvalInstance", { businessType: "contract_version", businessId: versionId });
  return {
    version, contract, applicant: str(approvals[approvals.length - 1] ?? {}, "applicantUserId") || str(contract, "ownerUserId")
  };
}
const contractArchiveStates = ["seal_approved_pending_archive", "pending_archive_confirm", "effective", "superseded", "terminated", "closed"];
const contractPostApprovalStates = ["approved_pending_seal", "in_seal", "seal_approved_pending_archive", ...contractArchiveStates];
const seal = source("contract_seal", "用章审批", "contractVersion", { status: { in: contractPostApprovalStates } }, async (db, row, identity) => {
  if (!contractPostApprovalStates.includes(str(row, "status")))
    return null;
  const context = await contractContext(db, str(row, "id"));
  if (!context)
    return null;
  const tasks = await many(db, "contractSealTask", { contractVersionId: str(row, "id") });
  const task = tasks.filter(t => str(t, "status") !== "cancelled").at(-1);
  const governed = row.contractGovernanceVersion === 1 || row.numericProtocolVersion === 2;
  if (governed && !task)
    return null;
  const sealHistory = await auditHistory(db, "contract_version", str(row, "id"), { "contract.seal.approve": "同意用章", "contract.seal.v2.confirm": "确认已盖章" });
  const pending = str(row, "status") === "approved_pending_seal" && (!task || ["pending_approval", "in_seal"].includes(str(task, "status")));
  const result = one(row, identity, {
    projectId: str(context.contract, "projectId"), applicant: context.applicant, handlers: people(str(context.contract, "ownerUserId"), task ? str(task, "handlerUserId") : undefined), code: str(context.contract, "code") || str(context.contract, "name") || "历史合同",
    summary: str(context.contract, "name") || str(context.contract, "code") || "历史合同",
    payerName: contractPartyAName(context.contract, row),
    payeeName: str(context.contract, "counterparty") || null,
    targetPath: `/合同管理/${encodeURIComponent(str(context.contract, "id"))}`,
    roles: ["comprehensive_director"], scope: governed ? "global" : "global_or_project", pending, approved: str(row, "status") !== "approved_pending_seal",
    participants: task ? people(str(task, "handlerUserId"), str(task, "approvedByUserId"), str(task, "completedByUserId")) : [],
    history: mergeHistory(task ? event(task, "approvedByUserId", "approvedAt", "同意用章") : [], sealHistory)
  });
  if (task)
    result.lockTargets.push({ table: "ContractSealTask", id: str(task, "id") });
  return result;
}, { status: "approved_pending_seal" });
const contractArchive = source("contract_archive", "合同归档确认", "contractVersion", { status: { in: contractArchiveStates } }, async (db, row, identity) => {
  if (!contractArchiveStates.includes(str(row, "status")))
    return null;
  const c = await contractContext(db, str(row, "id"));
  if (!c)
    return null;
  const isV2 = row.numericProtocolVersion === 2;
  const governed = row.contractGovernanceVersion === 1 && !isV2;
  const records = await many(db, governed ? "contractFormalFile" : "contractArchiveFile", { contractVersionId: str(row, "id"), ...(governed ? { purpose: "mutually_signed_final" } : {}) });
  const v2Reviews = await many(db, "contractV2ArchiveReview", { contractVersionId: str(row, "id") });
  const pendingV2Review = v2Reviews.find(r => str(r, "status") === "pending_confirm");
  const activeOrHistoricalV2Reviews = v2Reviews.filter(r => !["draft", "withdrawn", "abandoned"].includes(str(r, "status")));
  const v2History = activeOrHistoricalV2Reviews.flatMap(r => event(r, "reviewedByUserId", "reviewedAt", str(r, "status") === "returned" ? "归档退回补正" : "归档确认", "returnReason"));
  const history = mergeHistory(
    [...records.flatMap(r => event(r, "confirmedByUserId", "confirmedAt", "归档确认")), ...v2History],
    await auditHistory(db, "contract_version", str(row, "id"), {
      "contract.archive.confirm": "归档确认",
      "contract.formal_file.return_correction": "归档退回补正",
      "contract.archive.v2.confirm": "归档确认",
      "contract.archive.v2.return": "归档退回补正"
    })
  );
  if (str(row, "status") === "seal_approved_pending_archive" && !records.length && !activeOrHistoricalV2Reviews.length && !history.length) return null;
  const tasks = governed || Boolean(pendingV2Review) || row.numericProtocolVersion === 2
    ? await many(db, "contractSealTask", { contractVersionId: str(row, "id"), status: { not: "cancelled" } })
    : [];
  const task = tasks.at(-1);
  const finalFile = records.find(record => str(record, "status") === "active");
  const ready = governed ? Boolean(task) && str(task!, "status") === "completed" && Boolean(finalFile) : records.some(r => str(r, "status") === "pending_confirm");
  const v2Pending = str(row, "status") === "seal_approved_pending_archive" && Boolean(pendingV2Review);
  const handlerId = task ? str(task, "handlerUserId") : str(c.contract, "ownerUserId");
  const excluded = v2Pending
    ? (str(pendingV2Review!, "submittedByUserId") !== handlerId ? people(str(pendingV2Review!, "submittedByUserId")) : [])
    : (governed && finalFile && str(finalFile, "uploadedByUserId") !== str(task ?? {}, "handlerUserId") ? people(str(finalFile, "uploadedByUserId")) : []);
  const result = one(row, identity, {
    projectId: str(c.contract, "projectId"), applicant: c.applicant, handlers: people(str(c.contract, "ownerUserId"), task ? str(task, "handlerUserId") : undefined), code: str(c.contract, "code") || str(c.contract, "name") || "历史合同",
    summary: str(c.contract, "name") || str(c.contract, "code") || "历史合同",
    payerName: contractPartyAName(c.contract, row),
    payeeName: str(c.contract, "counterparty") || null,
    targetPath: `/合同管理/${encodeURIComponent(str(c.contract, "id"))}`,
    roles: ["contract_director"], scope: governed || v2Pending || isV2 ? "global" : "global_or_project", exclude: excluded,
    pending: (str(row, "status") === "pending_archive_confirm" && ready) || v2Pending,
    approved: !["pending_archive_confirm", "seal_approved_pending_archive"].includes(str(row, "status")),
    participants: [
      ...records.flatMap(r => people(str(r, "uploadedByUserId"), str(r, "confirmedByUserId"))),
      ...v2Reviews.flatMap(r => people(str(r, "submittedByUserId"), str(r, "reviewedByUserId")))
    ],
    history
  });
  if (pendingV2Review) {
    result.lockTargets.push({ table: "ContractV2ArchiveReview", id: str(pendingV2Review, "id") });
    result.updatedAt = new Date(Math.max(result.updatedAt.getTime(), newest(pendingV2Review).getTime()));
  }
  return result;
}, { status: { in: ["pending_archive_confirm", "seal_approved_pending_archive"] } }, { supportsUpdatedAtPushdown: false });
const contractPostApproval = source(
  "contract_post_approval",
  "合同盖章与归档",
  "contractVersion",
  { status: { in: contractPostApprovalStates } },
  async (db, row, identity) => {
    const versionStatus = str(row, "status");
    if (!contractPostApprovalStates.includes(versionStatus)) return null;
    const c = await contractContext(db, str(row, "id"));
    if (!c) return null;
    const isV2 = row.numericProtocolVersion === 2;
    const isV1Governed = row.contractGovernanceVersion === 1 && !isV2;
    const governed = isV1Governed || isV2;
    const tasks = await many(db, "contractSealTask", { contractVersionId: str(row, "id") });
    const task = tasks.filter(t => str(t, "status") !== "cancelled").at(-1);
    if (governed && !task) return null;
    const v2Reviews = await many(db, "contractV2ArchiveReview", { contractVersionId: str(row, "id") });
    const records = await many(
      db,
      isV1Governed ? "contractFormalFile" : "contractArchiveFile",
      { contractVersionId: str(row, "id"), ...(isV1Governed ? { purpose: "mutually_signed_final" } : {}) }
    );
    const pendingV2Review = v2Reviews.find(r => str(r, "status") === "pending_confirm");
    const isEffectiveOrPast = ["effective", "superseded", "terminated", "closed"].includes(versionStatus);
    const isPendingSeal =
      versionStatus === "approved_pending_seal" &&
      (!task || ["pending_approval", "in_seal"].includes(str(task, "status")));
    const isPendingArchiveConfirm =
      !isEffectiveOrPast &&
      ((versionStatus === "seal_approved_pending_archive" && Boolean(pendingV2Review)) ||
        versionStatus === "pending_archive_confirm");
    const isPendingUpload =
      !isEffectiveOrPast && !isPendingSeal && !isPendingArchiveConfirm && versionStatus === "seal_approved_pending_archive";
    const handlerId = task ? str(task, "handlerUserId") : str(c.contract, "ownerUserId");
    const directorExclude = pendingV2Review
      ? (str(pendingV2Review, "submittedByUserId") !== handlerId ? people(str(pendingV2Review, "submittedByUserId")) : [])
      : [];
    const hasConfirmedV2Review = v2Reviews.some(r => str(r, "status") === "confirmed");
    const directUploadEvents = !v2Reviews.length
      ? records.flatMap(r =>
          event(
            r,
            "uploadedByUserId",
            date(r, "createdAt") ? "createdAt" : "confirmedAt",
            "上传双方签章原件",
            undefined,
            1
          )
        )
      : [];
    const storedHistory = [
      ...(task ? event(task, "completedByUserId", "completedAt", "确认已盖章", undefined, 0) : []),
      ...(task && !date(task, "completedAt") ? event(task, "approvedByUserId", "approvedAt", "同意用章", undefined, 0) : []),
      ...v2Reviews.flatMap(r => [
        ...event(r, "submittedByUserId", "createdAt", "上传双方签章原件", undefined, 1),
        ...(str(r, "status") === "returned"
          ? event(r, "reviewedByUserId", "reviewedAt", "归档退回补正", "returnReason", 2)
          : str(r, "status") === "confirmed"
            ? event(r, "reviewedByUserId", "reviewedAt", "归档确认", undefined, 2)
            : [])
      ]),
      ...directUploadEvents,
      ...(!hasConfirmedV2Review
        ? records.flatMap(r => event(r, "confirmedByUserId", "confirmedAt", "归档确认", undefined, 2))
        : [])
    ];
    const auditedHistory = await auditHistory(db, "contract_version", str(row, "id"), {
      "contract.seal.approve": { action: "同意用章", nodeIndex: 0 },
      "contract.seal.complete": { action: "确认已盖章", nodeIndex: 0 },
      "contract.seal.v2.confirm": { action: "确认已盖章", nodeIndex: 0 },
      "contract.archive.v2.submit": { action: "上传双方签章原件", nodeIndex: 1 },
      "contract.archive.v2.withdraw": { action: "撤回归档提交", nodeIndex: 1 },
      "contract.archive.v2.return": { action: "归档退回补正", nodeIndex: 2 },
      "contract.archive.v2.confirm": { action: "归档确认", nodeIndex: 2 },
      "contract.archive.confirm": { action: "归档确认", nodeIndex: 2 },
      "contract.archive.complete": { action: "归档生效", nodeIndex: 2 },
      "contract.formal_file.return_correction": { action: "归档退回补正", nodeIndex: 2 }
    });
    const history = mergeHistory(storedHistory, auditedHistory);
    const result = one(row, identity, {
      projectId: str(c.contract, "projectId"),
      applicant: c.applicant,
      handlers: people(
        str(c.contract, "ownerUserId"),
        task ? str(task, "handlerUserId") : undefined,
        pendingV2Review ? str(pendingV2Review, "submittedByUserId") : undefined
      ),
      code: str(c.contract, "code") || str(c.contract, "name") || "历史合同",
      summary: str(c.contract, "name") || str(c.contract, "code") || "历史合同",
      payerName: contractPartyAName(c.contract, row),
      payeeName: str(c.contract, "counterparty") || null,
      targetPath: `/合同管理/${encodeURIComponent(str(c.contract, "id"))}`,
      roles: ["comprehensive_director"],
      scope: governed ? "global" : "global_or_project",
      pending: !isEffectiveOrPast,
      approved: isEffectiveOrPast,
      participants: people(
        c.applicant,
        str(c.contract, "ownerUserId"),
        task ? str(task, "handlerUserId") : undefined,
        task ? str(task, "approvedByUserId") : undefined,
        task ? str(task, "completedByUserId") : undefined,
        ...v2Reviews.flatMap(r => people(str(r, "submittedByUserId"), str(r, "reviewedByUserId"))),
        ...records.flatMap(r => people(str(r, "uploadedByUserId"), str(r, "confirmedByUserId")))
      ),
      history
    });
    result.status = isEffectiveOrPast ? "approved" : "in_progress";
    result.currentNodeIndex = isEffectiveOrPast ? 3 : isPendingArchiveConfirm ? 2 : isPendingUpload ? 1 : 0;
    result.nodes = [
      {
        name: "综合部确认盖章",
        roleKeys: ["comprehensive_director"],
        scope: governed ? "global" : "global_or_project",
        historyActions: ["同意用章", "确认已盖章"],
        status: isPendingSeal ? "处理中" : "已通过"
      },
      {
        name: "上传双方签章原件",
        roleKeys: ["contract_staff", "contract_director"],
        scope: "global_or_project",
        historyActions: ["上传双方签章原件"],
        status: isPendingSeal ? "未开始" : isPendingUpload ? "处理中" : "已通过"
      },
      {
        name: "合同部主管归档确认",
        roleKeys: ["contract_director"],
        scope: governed ? "global" : "global_or_project",
        ...(directorExclude.length ? { excludeUserIds: directorExclude } : {}),
        historyActions: ["归档确认", "归档生效"],
        status: isEffectiveOrPast ? "已通过" : isPendingArchiveConfirm ? "处理中" : "未开始"
      }
    ];
    if (task) {
      result.lockTargets.push({ table: "ContractSealTask", id: str(task, "id") });
      result.updatedAt = new Date(Math.max(result.updatedAt.getTime(), newest(task).getTime()));
    }
    if (pendingV2Review) {
      result.lockTargets.push({ table: "ContractV2ArchiveReview", id: str(pendingV2Review, "id") });
      result.updatedAt = new Date(Math.max(result.updatedAt.getTime(), newest(pendingV2Review).getTime()));
    } else if (v2Reviews.length) {
      const latestReview = v2Reviews.at(-1)!;
      result.updatedAt = new Date(Math.max(result.updatedAt.getTime(), newest(latestReview).getTime()));
    }
    return result;
  },
  { status: { in: ["approved_pending_seal", "seal_approved_pending_archive", "pending_archive_confirm"] } },
  { supportsUpdatedAtPushdown: false, excludeFromMergedList: true, overdueNodeIndexes: [1] }
);
const settlementArchive = source("settlement_archive", "结算归档确认", "settlement", { status: { in: ["pending_archive_confirm", "archive_pending", "effective", "partially_paid", "paid"] } }, async (db, row, identity) => {
  const rowStatus = str(row, "status");
  if (!["pending_archive_confirm", "archive_pending", "effective", "partially_paid", "paid"].includes(rowStatus))
    return null;
  const isPendingArchiveConfirm = rowStatus === "pending_archive_confirm" || rowStatus === "archive_pending";
  const approvals = await many(db, "approvalInstance", { businessType: "settlement", businessId: str(row, "id") });
  const records = await many(db, "settlementArchiveFile", { settlementId: str(row, "id") });
  const signed = await many(db, "settlementSignedDocument", { settlementId: str(row, "id"), purpose: "final_internal_signed_copy", status: "active" });
  const ready = row.governanceVersion === 1 ? signed.length > 0 : records.some(r => str(r, "status") === "pending_confirm");
  const all = [...records, ...signed];
  const contract = str(row, "contractId") ? await get(db, "contract", str(row, "contractId")) : null;
  const contractVersion = contract
    ? await resolveContractPartyVersion(db, str(row, "contractId"), str(row, "contractVersionId"))
    : null;
  return one(row, identity, {
    projectId: str(row, "projectId"), applicant: str(row, "preparedByUserId") || str(approvals.at(-1) ?? {}, "applicantUserId"), handlers: people(str(row, "preparedByUserId"), str(approvals.at(-1) ?? {}, "applicantUserId")), code: str(row, "code") || "结算单",
    summary: [contract ? str(contract, "name") : "", str(row, "periodLabel")].filter(Boolean).join(" · ") || str(row, "code") || "结算单",
    payerName: contractPartyAName(contract, contractVersion),
    payeeName: contract ? (str(contract, "counterparty") || null) : null,
    targetPath: `/结算管理/${encodeURIComponent(str(row, "id"))}`,
    roles: ["contract_director"], pending: isPendingArchiveConfirm && ready, approved: !isPendingArchiveConfirm, participants: all.flatMap(r => people(str(r, "uploadedByUserId"), str(r, "confirmedByUserId"))), history: all.flatMap(r => event(r, "confirmedByUserId", "confirmedAt", "归档确认"))
  });
}, { status: { in: ["pending_archive_confirm", "archive_pending"] } });
const receipt = source("receipt_review", "收货复核", "spotProcurementReceipt", { firstSubmittedAt: { not: null } }, async (db, row, identity) => {
  if (!date(row, "firstSubmittedAt") && !date(row, "submittedAt"))
    return null;
  const procurement = await get(db, "spotProcurement", str(row, "procurementId"));
  if (!procurement)
    return null;
  const reviews = await many(db, "spotProcurementReceiptReview", { receiptId: str(row, "id") });
  const version = await get(db, "spotProcurementVersion", str(row, "procurementVersionId"));
  const revisions = await many(db, "spotProcurementReceiptRevision", { receiptId: str(row, "id"), revisionNo: row.currentRevisionNo });
  const revision = revisions[0];
  const active = str(procurement, "status") === "approved_in_progress" && Boolean(version) && str(version!, "status") === "approved" && str(procurement, "currentVersionId") === str(row, "procurementVersionId") && Boolean(revision) && str(revision!, "procurementVersionId") === str(row, "procurementVersionId") && str(procurement, "handlerUserId") === str(row, "handlerUserId") && str(version!, "handlerUserId") === str(row, "handlerUserId") && str(revision!, "handlerUserId") === str(row, "handlerUserId") && Boolean(date(revision!, "submittedAt"));
  const result = one(row, identity, {
    projectId: str(row, "projectId"), applicant: str(row, "submittedByUserId") || str(row, "handlerUserId"), handlers: people(str(row, "handlerUserId"), str(procurement, "applicantUserId"), str(procurement, "handlerUserId")), code: str(procurement, "code") || "收货单",
    summary: (version ? str(version, "reason") : "") || str(procurement, "code") || "收货单",
    payeeName: (version ? str(version, "supplierNameSnapshot") : "") || str(procurement, "supplierNameSnapshot") || null,
    targetPath: `/零星采购/${encodeURIComponent(str(row, "procurementId"))}`,
    roles: ["material_director"], pending: str(row, "status") === "submitted" && active, approved: ["reviewed", "locked"].includes(str(row, "status")),
    participants: people(str(row, "handlerUserId"), str(row, "createdByUserId"), ...reviews.map(r => str(r, "reviewedByUserId"))), history: reviews.flatMap(r => event(r, "reviewedByUserId", "createdAt", str(r, "decision") === "approved" ? "收货复核通过" : str(r, "decision") === "returned" ? "收货退回" : "撤销复核", "comment"))
  });
  result.lockTargets.unshift({ table: "SpotProcurement", id: str(row, "procurementId") });
  return result;
}, { firstSubmittedAt: { not: null }, status: "submitted" });
const tax = source("tax_fact_review", "合同税务事实复核", "contractTaxFactRevision", { submittedAt: { not: null } }, async (db, row, identity) => {
  if (!date(row, "submittedAt"))
    return null;
  const contract = await get(db, "contract", str(row, "contractId"));
  if (!contract)
    return null;
  const contractVersion = await resolveContractPartyVersion(
    db,
    str(row, "contractId"),
    str(row, "contractVersionId")
  );
  const state = str(row, "status");
  const pending = ["pending_finance_review", "pending_contract_confirmation"].includes(state);
  const approved = state === "confirmed";
  const result = one(row, identity, {
    projectId: str(row, "projectId"), applicant: str(row, "submittedByUserId") || str(row, "createdByUserId"), handlers: people(str(row, "createdByUserId"), str(contract, "ownerUserId")), code: str(contract, "code") || str(contract, "name") || "税务事实", payerName: contractPartyAName(contract, contractVersion), payeeName: str(contract, "counterparty") || null, roles: ["finance_director"], pending, approved, cancelled: state === "abandoned", participants: people(str(row, "financeReviewedByUserId"), str(row, "confirmedByUserId")), history: [
      ...event(row, "financeReviewedByUserId", "financeReviewedAt", state === "rejected" && !date(row, "confirmedAt") ? "财务复核驳回" : "财务复核通过", "financeReviewComment"), ...event(row, "confirmedByUserId", "confirmedAt", state === "rejected" ? "合同确认驳回" : "合同确认通过", "contractReviewComment")
    ]
  });
  const reviewedHistory = await auditHistory(db, "contract_tax_fact_revision", str(row, "id"), {
    "contract.tax_fact_revision.finance_approve": "财务复核通过", "contract.tax_fact_revision.finance_reject": "财务复核驳回",
    "contract.tax_fact_revision.contract_reject": "合同确认驳回", "contract.tax_fact_revision.confirm": "合同确认通过", "contract.tax_fact_revision.correction_confirm": "合同确认通过"
  });
  if(reviewedHistory.length) result.history = reviewedHistory;
  result.currentNodeIndex = approved ? 2 : state === "pending_contract_confirmation" || Boolean(date(row, "confirmedAt")) ? 1 : 0;
  result.nodes = [
    {
      name: "财务复核", roleKeys: ["finance_director"], scope: "global_or_project", status: result.currentNodeIndex > 0 ? "已通过" : pending ? "处理中" : state === "rejected" ? "已驳回" : "未执行"
    }, {
      name: "合同部确认", roleKeys: ["contract_director"], scope: "global_or_project", status: approved ? "已通过" : state === "pending_contract_confirmation" ? "处理中" : result.currentNodeIndex === 1 && state === "rejected" ? "已驳回" : pending ? "未开始" : "未执行"
    }
  ];
  result.lockTargets.unshift({ table: "ContractVersion", id: str(row, "contractVersionId") });
  return result;
}, { submittedAt: { not: null }, status: { in: ["pending_finance_review", "pending_contract_confirmation"] } });
const correction = source("takeover_correction", "历史接管更正复核", "contractTakeoverCorrection", { submittedAt: { not: null } }, async (db, row, identity) => {
  if (str(row, "status") === "draft" || (!date(row, "submittedAt") && str(row, "status") !== "submitted"))
    return null;
  const takeover = await get(db, "contractTakeover", str(row, "takeoverId"));
  if (!takeover)
    return null;
  const contract = await get(db, "contract", str(takeover, "contractId"));
  const contractVersion = contract
    ? await resolveContractPartyVersion(
        db,
        str(takeover, "contractId"),
        str(takeover, "contractVersionId")
      )
    : null;
  const scope = str(row, "correctionScope");
  const company = str(row, "correctionType") === "company_entity";
  const role: RoleKey = company || scope === "historical_settlement" ? "contract_director" : "finance_director";
  if (!company && !["historical_settlement", "historical_payment", "historical_advance", "abnormal_overpay"].includes(scope))
    return null;
  return one(row, identity, {
    projectId: str(row, "projectId"), applicant: str(row, "submittedByUserId") || str(row, "createdByUserId"), handlers: people(str(row, "responsibleUserId"), str(row, "createdByUserId"), contract ? str(contract, "ownerUserId") : undefined), code: contract ? (str(contract, "code") || str(contract, "name")) : "历史合同更正", payerName: contractPartyAName(contract, contractVersion), payeeName: contract ? (str(contract, "counterparty") || null) : null, roles: [role], pending: str(row, "status") === "submitted" && str(takeover, "takeoverStatus") === "confirmed", approved: ["applied", "confirmed"].includes(str(row, "status")), participants: people(str(row, "reviewedByUserId"), str(row, "appliedByUserId"), str(row, "responsibleUserId")), history: event(row, "reviewedByUserId", "reviewedAt", str(row, "status") === "rejected" ? "更正驳回" : "更正复核通过", "reviewComment")
  });
}, { submittedAt: { not: null }, status: "submitted" });
const takeover = source("takeover_review", "历史合同接管复核", "contractTakeover", { OR: [{ submittedAt: { not: null } }, { takeoverStatus: { in: ["pending_cashier", "pending_finance_review", "pending_finance", "pending_review"] } }] }, async (db, row, identity) => {
  const state = str(row, "takeoverStatus");
  if (state === "draft") return null;
  if (!date(row, "submittedAt") && !["pending_cashier", "pending_finance_review", "pending_finance", "pending_review"].includes(state))
    return null;
  const contract = await get(db, "contract", str(row, "contractId"));
  const contractVersion = contract
    ? await resolveContractPartyVersion(db, str(row, "contractId"), str(row, "contractVersionId"))
    : null;
  const cashierFilledAt = date(row, "cashierFilledAt");
  const cashierFilledByUserId = str(row, "cashierFilledByUserId");
  const financeConfirmedAt = date(row, "historicalBalanceConfirmedAt");
  const financeConfirmedByUserId = str(row, "historicalBalanceConfirmedByUserId");
  const isNew4Step = ["pending_cashier", "pending_finance_review"].includes(state) || Boolean(cashierFilledAt);
  const hasFinanceStage = isNew4Step || state === "pending_finance" || Boolean(financeConfirmedAt);
  const pendingStates = ["pending_cashier", "pending_finance_review", "pending_finance", "pending_review"];
  const currentRoles: RoleKey[] =
    ["pending_cashier", "pending_finance"].includes(state) ? ["finance_staff"]
      : state === "pending_finance_review" ? ["finance_director"]
      : ["contract_director"];
  const result = one(row, identity, {
    projectId: str(row, "projectId"), applicant: str(row, "submittedByUserId") || str(row, "createdByUserId"), handlers: people(str(row, "responsibleUserId"), str(row, "createdByUserId"), contract ? str(contract, "ownerUserId") : undefined), code: contract ? (str(contract, "code") || str(contract, "name")) : "历史接管",
    payerName: contractPartyAName(contract, contractVersion),
    payeeName: contract ? (str(contract, "counterparty") || null) : null,
    roles: currentRoles,
    pending: pendingStates.includes(state), approved: state === "confirmed", cancelled: state === "abandoned",
    participants: people(str(row, "responsibleUserId"), cashierFilledByUserId, financeConfirmedByUserId, str(row, "confirmedByUserId")),
    history: mergeHistory(
      [
        ...event(row, "cashierFilledByUserId", "cashierFilledAt", "出纳填报期初已付", "cashierNote"),
        ...event(row, "historicalBalanceConfirmedByUserId", "historicalBalanceConfirmedAt", "财务主管复核通过", "financeReviewNote"),
        ...event(row, "confirmedByUserId", "confirmedAt", "合同部主管复核归档", "reviewComment")
      ],
      await auditHistory(db, "contract_takeover", str(row, "id"), {
        "contract_takeover.cashier_submit": "出纳填报期初已付",
        "contract_takeover.cashier_reject": "出纳退回合同员",
        "contract_takeover.finance_confirm": "财务主管复核通过",
        "contract_takeover.finance_reject": "财务主管退回",
        "contract_takeover.confirm": "合同部主管复核归档",
        "contract_takeover.return_for_supplement": "退回补充"
      })
    )
  });
  if (isNew4Step) {
    const cashierDone = state !== "pending_cashier" && (Boolean(cashierFilledAt) || ["pending_finance_review", "pending_review", "confirmed"].includes(state));
    const financeDone = !["pending_cashier", "pending_finance_review"].includes(state) && (Boolean(financeConfirmedAt) || ["pending_review", "confirmed"].includes(state));
    result.nodes = [
      {
        name: "出纳填期初已付", roleKeys: ["finance_staff"], scope: "global",
        status: cashierDone ? "已通过" : state === "pending_cashier" ? "处理中" : state === "needs_supplement" ? "已驳回" : "未执行"
      },
      {
        name: "财务主管复核", roleKeys: ["finance_director"], scope: "global",
        status: financeDone ? "已通过" : state === "pending_finance_review" ? "处理中" : cashierDone && state === "needs_supplement" ? "已驳回" : state === "pending_cashier" ? "未开始" : "未执行"
      },
      {
        name: "合同部主管复核并归档", roleKeys: ["contract_director"], scope: "global_or_project",
        status: state === "confirmed" ? "已通过" : state === "pending_review" ? "处理中" : financeDone && state === "needs_supplement" ? "已驳回" : ["pending_cashier", "pending_finance_review"].includes(state) ? "未开始" : "未执行"
      }
    ];
    result.currentNodeIndex = state === "confirmed" ? 3 : financeDone ? 2 : cashierDone ? 1 : 0;
  } else if (hasFinanceStage) {
    const financeDone = state !== "pending_finance" && Boolean(financeConfirmedAt);
    result.nodes = [
      {
        name: "出纳填期初已付", roleKeys: ["finance_staff"], scope: "global",
        status: financeDone ? "已通过" : state === "pending_finance" ? "处理中" : state === "needs_supplement" ? "已驳回" : "未执行"
      },
      {
        name: "财务主管复核", roleKeys: ["finance_director"], scope: "global",
        status: financeDone ? "已通过" : state === "pending_finance" ? "未开始" : "未执行"
      },
      {
        name: "合同部主管复核并归档", roleKeys: ["contract_director"], scope: "global_or_project",
        status: state === "confirmed" ? "已通过" : state === "pending_review" ? "处理中" : financeDone && state === "needs_supplement" ? "已驳回" : state === "pending_finance" ? "未开始" : "未执行"
      }
    ];
    result.currentNodeIndex = state === "confirmed" ? 3 : financeDone ? 2 : 0;
  }
  return result;
}, { takeoverStatus: { in: ["pending_cashier", "pending_finance_review", "pending_finance", "pending_review"] } });
const takeoverBatch = source("takeover_batch_review", "历史接管批次验收", "contractTakeoverBatch", { status: { in: ["drafts_generated", "under_review", "accepted", "limited_accepted", "disputed"] } }, async (db, row, identity) => {
  if (!["drafts_generated", "under_review", "accepted", "limited_accepted", "disputed"].includes(str(row, "status")))
    return null;
  const logs = await many(db, "auditLog", { businessType: "contract_takeover_batch", businessId: str(row, "id"), action: "contract_takeover_batch.review" });
  return one(row, identity, {
    projectId: str(row, "projectId"), applicant: str(row, "createdByUserId"), handlers: people(str(row, "responsibleUserId")), code: str(row, "batchNo") || identity.title, roles: ["contract_director"], pending: ["drafts_generated", "under_review"].includes(str(row, "status")), approved: ["accepted", "limited_accepted"].includes(str(row, "status")), participants: people(str(row, "responsibleUserId"), ...logs.map(log => str(log, "actorUserId"))), history: logs.flatMap(log => event(log, "actorUserId", "createdAt", "批次复核"))
  });
}, { status: { in: ["drafts_generated", "under_review"] } });
const abnormal = source("abnormal_termination", "零采异常终止确认", "spotProcurementAbnormalTermination", {}, async (db, row, identity) => {
  const procurement = await get(db, "spotProcurement", str(row, "procurementId"));
  if (!procurement)
    return null;
  const result = one(row, identity, {
    projectId: str(procurement, "projectId"), applicant: str(row, "requestedByUserId"), handlers: people(str(procurement, "applicantUserId"), str(procurement, "handlerUserId")), code: str(procurement, "code") || "零采异常终止", roles: ["finance_director"], pending: str(row, "status") === "requested" && str(procurement, "status") === "approved_in_progress", approved: str(row, "status") === "confirmed", participants: people(str(row, "confirmedByUserId"), str(row, "rejectedByUserId")), history: [
      ...event(row, "confirmedByUserId", "confirmedAt", "异常终止确认"), ...event(row, "rejectedByUserId", "rejectedAt", "异常终止驳回", "rejectionReason")
    ]
  });
  result.lockTargets.unshift({ table: "SpotProcurement", id: str(procurement, "id") });
  return result;
}, { status: "requested" });
const repayment = source("loan_repayment", "员工还款确认", "employeeLoanRepayment", {}, async (db, row, identity) => {
  const account = await get(db, "employeeProjectLoanAccount", str(row, "loanAccountId"));
  if (!account)
    return null;
  const scope = str(account, "scopeKey");
  if (!scope.startsWith("project:"))
    return null;
  return one(row, identity, {
    projectId: scope.slice(8), applicant: str(row, "recordedByUserId"), code: "员工还款", roles: ["finance_director"], pending: false, approved: str(row, "status") === "confirmed", cancelled: str(row, "status") === "reversed", participants: people(str(account, "userId"), str(row, "confirmedByUserId"), str(row, "reversedByUserId")), history: [
      ...event(row, "recordedByUserId", "createdAt", "登记还款"), ...event(row, "confirmedByUserId", "confirmedAt", "确认还款", "confirmationNote"), ...event(row, "reversedByUserId", "reversedAt", "冲销还款", "reversalReason")
    ]
  });
}, null);
function invoice(kind: "no_invoice" | "invoice_exception", modelName: string, title: string) {
  return source(kind, title, modelName, {}, async (db, row, identity) => {
    const procurement = await get(db, "spotProcurement", str(row, "procurementId"));
    const receiptRow = await get(db, "spotProcurementReceipt", str(row, "receiptId"));
    if (!procurement || !receiptRow)
      return null;
    const version = await get(db, "spotProcurementVersion", str(row, "procurementVersionId"));
    const payments = await many(db, "spotProcurementPayment", { procurementId: str(procurement, "id") });
    const lines = await many(db, "spotProcurementReceiptLine", { receiptId: str(receiptRow, "id"), receiptRevisionNo: receiptRow.currentRevisionNo });
    const revisions = await many(db, "spotProcurementReceiptRevision", { receiptId: str(receiptRow, "id"), revisionNo: receiptRow.currentRevisionNo });
    const reviews = await many(db, "spotProcurementReceiptReview", { receiptId: str(receiptRow, "id") });
    const latestReview = reviews.sort((a, b) => Number(b.sequenceNo) - Number(a.sequenceNo))[0];
    const revision = revisions[0];
    const validReceipt = Boolean(revision) && str(revision!, "procurementId") === str(procurement, "id") && str(revision!, "procurementVersionId") === str(row, "procurementVersionId") && revision!.actualCostCents === receiptRow.actualCostCents && Boolean(latestReview) && str(latestReview!, "decision") === "approved" && latestReview!.receiptRevisionNo === receiptRow.currentRevisionNo && str(latestReview!, "procurementVersionId") === str(row, "procurementVersionId");
    const sameVersion = validReceipt && str(procurement, "status") === "approved_in_progress" && str(procurement, "currentVersionId") === str(row, "procurementVersionId") && Boolean(version) && str(version!, "status") === "approved" && str(receiptRow, "procurementVersionId") === str(row, "procurementVersionId") && receiptRow.currentRevisionNo === row.receiptRevisionNo && str(row, "projectId") === str(procurement, "projectId") && !payments.some(p => p.paymentType !== null) && lines.some(line => str(line, "procurementLineId") === str(row, "procurementLineId"));
    const result = one(row, identity, {
      projectId: str(row, "projectId"), applicant: str(row, "submittedByUserId"), handlers: people(str(procurement, "applicantUserId"), str(procurement, "handlerUserId")), code: str(procurement, "code") || title, roles: ["finance_director"], pending: str(row, "status") === "pending_review" && sameVersion && str(receiptRow, "status") === "reviewed", approved: str(row, "status") === "confirmed", cancelled: str(row, "status") === "reversed", participants: people(str(row, "reviewedByUserId"), str(row, "reversedByUserId")), history: [
        ...event(row, "reviewedByUserId", "reviewedAt", str(row, "status") === "returned" ? "退回" : "确认", "reviewComment"), ...event(row, "reversedByUserId", "reversedAt", "冲销", "reversalReason")
      ]
    });
    result.lockTargets.unshift({ table: "SpotProcurement", id: str(procurement, "id") }, { table: "SpotProcurementReceipt", id: str(receiptRow, "id") });
    return result;
  }, { status: "pending_review" });
}
function fact(kind: string, modelName: string, title: string, roles: RoleKey[], codeField: string) {
  return source(kind, title, modelName, { status: { in: ["pending_confirm", "confirmed", "effective", "voided"] } }, async (_db, row, identity) => {
    if (!["pending_confirm", "confirmed", "effective", "voided"].includes(str(row, "status")))
      return null;
    if (kind === "upstream_fund" && str(row, "factType") === "unreconciled_receipt_difference")
      return null;
    const isConstructionPaymentCorrection =
      ["upstream_fund", "affiliate_payment"].includes(kind) &&
      (["reversal", "correction"].includes(str(row, "entryKind")) || Boolean(str(row, "adjustsFactId")));
    const requiresFinanceDirector =
      ["upstream_fund", "affiliate_payment"].includes(kind) &&
      (str(row, "basisType") === "oral" ||
        isConstructionPaymentCorrection ||
        (kind === "upstream_fund" && str(row, "factType") === "affiliate_remittance_to_company"));
    const isUpstreamAffiliateOutflow =
      kind === "upstream_fund" &&
      ["affiliate_remittance_to_company", "affiliate_deduction"].includes(str(row, "factType"));
    const factPayerName =
      kind === "owner_contract"
        ? (str(row, "ownerName") || null)
        : kind === "upstream_settlement"
          ? (str(row, "approvingPartyName") || null)
          : kind === "upstream_fund" && !isUpstreamAffiliateOutflow
            ? (str(row, "counterpartyName") || str(row, "affiliateNameSnapshot") || null)
            : (str(row, "affiliateNameSnapshot") || null);
    const factPayeeName =
      kind === "owner_contract"
        ? (str(row, "generalContractorNameSnapshot") || str(row, "affiliateNameSnapshot") || null)
        : kind === "affiliate_company_contract"
          ? (str(row, "companyEntityNameSnapshot") || null)
          : kind === "upstream_settlement"
            ? (str(row, "affiliateNameSnapshot") || null)
            : kind === "upstream_fund" && !isUpstreamAffiliateOutflow
              ? (str(row, "affiliateNameSnapshot") || null)
              : (str(row, "counterpartyName") || null);
    return one(row, identity, {
      projectId: str(row, "projectId"), applicant: str(row, "recordedByUserId"), code: str(row, codeField) || title,
      payerName: factPayerName,
      payeeName: factPayeeName,
      roles: requiresFinanceDirector ? ["finance_director"] : roles,
      pending: str(row, "status") === "pending_confirm" && !date(row, "voidedAt"),
      approved: ["confirmed", "effective"].includes(str(row, "status")) && !date(row, "voidedAt"),
      cancelled: Boolean(date(row, "voidedAt")) || str(row, "status") === "voided",
      participants: people(str(row, "confirmedByUserId")),
      history: event(row, "confirmedByUserId", "confirmedAt", "确认")
    });
  }, kind === "upstream_fund" ? { status: "pending_confirm", factType: { not: "unreconciled_receipt_difference" } } : { status: "pending_confirm" });
}
function template(kind: string, modelName: string, title: string, parentModel: string, parentKey: string, roles: RoleKey[], active = true) {
  return source(kind, title, modelName, { status: { in: ["submitted", "published", "stopped", "revoked"] } }, async (db, row, identity) => {
    if (!["submitted", "published", "stopped", "revoked"].includes(str(row, "status")))
      return null;
    const parent = await get(db, parentModel, str(row, parentKey));
    if (!parent)
      return null;
    return one(row, identity, {
      projectId: null, applicant: str(row, "submittedByUserId"), code: str(parent, "name") || str(parent, "title") || title, roles, scope: "global", pending: str(row, "status") === "submitted", approved: Boolean(date(row, "publishedAt")), cancelled: ["stopped", "revoked"].includes(str(row, "status")), participants: people(str(row, "publishedByUserId")), history: event(row, "publishedByUserId", "publishedAt", "审核发布")
    });
  }, active ? { status: "submitted" } : null);
}
// Department confirmations are independently actionable; saving facts creates the durable pending stage.
function takeoverSide(side: "contract" | "finance") {
  return source(`takeover_${side}_confirmation`, side === "contract" ? "历史接管合同侧确认" : "历史接管财务侧确认", "contractTakeover", {}, async (db, row, identity) => {
    const contractFacts = await findUniqueWhere(db, "contractTakeoverContractFacts", { takeoverId: str(row, "id") });
    const financeFacts = await findUniqueWhere(db, "contractTakeoverFinanceFacts", { takeoverId: str(row, "id") });
    const facts = side === "contract" ? contractFacts : financeFacts;
    if (!contractFacts || !facts)
      return null;
    const takeoverState = str(row, "takeoverStatus");
    const terminated = ["abandoned", "voided"].includes(takeoverState);
    const contract = await get(db, "contract", str(row, "contractId"));
    const contractVersion = contract
      ? await resolveContractPartyVersion(db, str(row, "contractId"), str(row, "contractVersionId"))
      : null;
    const events = await many(db, "contractTakeoverConfirmationEvent", { takeoverId: str(row, "id") });
    const history = events.flatMap(e => event(e, "actorUserId", "createdAt", `${str(e, "side") === "contract" ? "合同侧" : "财务侧"}${str(e, "action") === "confirm" ? "确认" : "撤回确认"}`, "reason"));
    const current = side === "contract" || financeFacts!.basedOnFinanceBasisRevision === contractFacts.financeBasisRevision;
    const result = one(row, identity, {
      projectId: str(row, "projectId"), applicant: str(facts, "updatedByUserId") || str(row, "createdByUserId"), handlers: people(str(row, "createdByUserId"), contract ? str(contract, "ownerUserId") : undefined), code: contract ? (str(contract, "code") || str(contract, "name")) : identity.title, payerName: contractPartyAName(contract, contractVersion), payeeName: contract ? (str(contract, "counterparty") || null) : null, roles: [side === "contract" ? "contract_director" : "finance_director"], pending: !terminated && !date(row, "activatedAt") && facts.confirmedRevision === null && current, approved: !terminated && facts.confirmedRevision === facts.revision, cancelled: terminated || (Boolean(date(row, "activatedAt")) && facts.confirmedRevision !== facts.revision), participants: people(str(row, "createdByUserId"), str(contractFacts, "updatedByUserId"), str(financeFacts ?? {}, "updatedByUserId"), ...history.map(e => e.actorUserId)), history,
      revision: typeof facts.revision === "number" && Number.isInteger(facts.revision) ? facts.revision : null
    });
    // Every writer locks the takeover root before the facts, so the root lock protects both revisions.
    result.updatedAt = new Date(Math.max(result.updatedAt.getTime(), newest(contractFacts).getTime(), financeFacts ? newest(financeFacts).getTime() : 0));
    const otherSide = side === "contract" ? "finance" : "contract";
    const otherFacts = otherSide === "contract" ? contractFacts : financeFacts;
    const otherCurrent = otherSide === "contract" || (financeFacts !== null && financeFacts.basedOnFinanceBasisRevision === contractFacts.financeBasisRevision);
    result.nodes.push({
      name: otherSide === "contract" ? "合同侧确认" : "财务侧确认", roleKeys: [otherSide === "contract" ? "contract_director" : "finance_director"], scope: "global_or_project", status: terminated ? "未执行" : otherFacts && otherFacts.confirmedRevision === otherFacts.revision ? "已通过" : otherFacts && otherCurrent && !date(row, "activatedAt") ? "处理中" : "未开始"
    });
    // This projection represents one independent confirmation, not a sequential dependency.
    result.currentNodeIndex = 0;
    return result;
  }, { activatedAt: null, takeoverStatus: { notIn: ["abandoned", "voided"] } }, { supportsUpdatedAtPushdown: false });
}
async function projectAllowsPending(db: Db, projectId: string | null) {
  if (!projectId) return true;
  const project = await get(db, "project", projectId);
  return project?.isActive === true;
}
function ledgerConfirmation(kind: string, title: string, modelName: string, role: RoleKey, scope: IndependentReviewNode["scope"], actionPrefix: string) {
  return source(kind, title, modelName, {status:{in:["pending_confirm","confirmed","returned"]}}, async(db,row,identity)=>{
    if(!["pending_confirm","confirmed","returned"].includes(str(row,"status")))return null;
    const history=await auditHistory(db,kind,str(row,"id"),{[`${actionPrefix}.confirm`]:"复核确认",[`${actionPrefix}.return`]:"退回"});
    const projectId=str(row,"projectId")||null;
    const result=one(row,identity,{projectId,applicant:str(row,"recordedByUserId"),code:title,roles:[role],scope,
      pending:str(row,"status")==="pending_confirm"&&await projectAllowsPending(db,projectId),approved:str(row,"status")==="confirmed",exclude:people(str(row,"recordedByUserId")),
      participants:people(str(row,"confirmedByUserId")),history:mergeHistory(event(row,"confirmedByUserId","confirmedAt","复核确认"),history)});
    result.requiresActiveProject = true;
    if(projectId)result.lockTargets.unshift({table:"Project",id:projectId});
    return result;
  }, { status: "pending_confirm" });
}
const economicReview=source("contract_economic_review","履约范围复核","contractEconomicReview",{status:{in:["pending_review","pending_finance","confirmed","returned","superseded"]}},async(db,row,identity)=>{
  if(!["pending_review","pending_finance","confirmed","returned","superseded"].includes(str(row,"status")))return null;
  const state=str(row,"status");const needsFinance=row.financeRequired===true;
  const history=await auditHistory(db,"contract_economic_review",str(row,"id"),{"contract.economic_review.review":"复核通过","contract.economic_review.return":"退回"});
  const actionable=await projectAllowsPending(db,str(row,"projectId"));
  const result=one(row,identity,{projectId:str(row,"projectId"),applicant:str(row,"preparedByUserId"),code:"履约范围复核",roles:["contract_director"],pending:["pending_review","pending_finance"].includes(state)&&actionable,approved:state==="confirmed",cancelled:state==="superseded",participants:people(str(row,"contractReviewedById"),str(row,"financeReviewedById")),history});
  const stage=state==="pending_finance"||Boolean(str(row,"contractReviewedById"))?1:0;
  result.nodes=[{name:"合同部复核",roleKeys:["contract_director"],scope:"global_or_project",excludeUserIds:people(str(row,"preparedByUserId")),status:stage>0||state==="confirmed"?"已通过":state==="pending_review"&&actionable?"处理中":state==="returned"?"已驳回":"未开始"}];
  if(needsFinance)result.nodes.push({name:"财务复核",roleKeys:["finance_director"],scope:"global_or_project",excludeUserIds:people(str(row,"preparedByUserId"),str(row,"contractReviewedById")),status:state==="confirmed"?"已通过":state==="pending_finance"&&actionable?"处理中":state==="returned"&&stage===1?"已驳回":state==="pending_review"?"未开始":"未执行"});
  result.currentNodeIndex=state==="confirmed"?result.nodes.length:stage;
  result.requiresActiveProject = true;
  result.lockTargets.unshift({table:"Project",id:str(row,"projectId")});return result;
}, { status: { in: ["pending_review", "pending_finance"] } });
const employeeRegistration=source("employee_registration","员工入职审核","employeeRegistration",{status:{in:["pending","chairman_review","approved","returned"]}},async(db,row,identity)=>{
  if(!["pending","chairman_review","approved","returned"].includes(str(row,"status")))return null;
  const history=await auditHistory(db,"employee_registration",str(row,"id"),{"employee.registration.approve":"入职批准","employee.registration.return":"退回修改","employee.registration.refer":"转交董事长"});
  const state=str(row,"status");const referred=state!=="pending"&&(state==="chairman_review"||history.some(event=>event.action==="转交董事长"));
  // Pending external applicants do not have a User account. Never manufacture a user ID or SMS recipient.
  const applicant=state==="approved"?str(row,"userId"):"";
  const result=one(row,identity,{projectId:null,applicant,code:"入职申请",roles:["comprehensive_director"],scope:"global",pending:["pending","chairman_review"].includes(state),approved:state==="approved",participants:people(str(row,"reviewedBy")),history});
  result.applicantName=applicant?undefined:"待入职人员";
  // 初审阶段催办与超期提醒仅通知综合部主管；董事长保留页面直批权，转交董事长后才定向通知董事长。
  result.nodes=[{name:"入职初审",roleKeys:["comprehensive_director"],scope:"global",status:referred||state==="approved"?"已通过":state==="pending"?"处理中":"已驳回"},
    {name:"董事长复核（转交后）",roleKeys:["chairman"],scope:"global",status:state==="chairman_review"?"处理中":referred&&state==="approved"?"已通过":referred&&state==="returned"?"已驳回":state==="pending"?"未开始":"未执行"}];
  result.currentNodeIndex=state==="approved"?2:referred?1:0;return result;
}, { status: { in: ["pending", "chairman_review"] } });
function fundHistoricalReceipt(
  kind: string,
  title: string,
  modelName: string,
  extraParticipantField?: string,
  extraWhere?: Row
) {
  const states = ["pending_review", "confirmed", "returned", "cancelled", "reversed"];
  return source(
    kind,
    title,
    modelName,
    { ...(extraWhere ?? {}), status: { in: states } },
    async (_db, row, identity) => {
      const state = str(row, "status");
      if (!states.includes(state)) return null;
      if (extraWhere) {
        for (const [key, expected] of Object.entries(extraWhere)) {
          if (row[key] !== expected) return null;
        }
      }
      const receiptPayerName =
        kind === "non_operating_income" || kind === "company_pool_receipt"
          ? (str(row, "payerName") || null)
          : kind === "outbound_loan_repayment"
            ? (str(row, "actualPayerName") || str(row, "borrowerNameSnapshot") || null)
            : kind === "offline_paid_backfill" || kind === "bank_fee_registration"
              ? (str(row, "accountNameSnapshot") || null)
              : kind === "outbound_loan_backfill"
                ? (str(row, "accountNameSnapshot") || (str(row, "fundingChannel") === "public_cash" ? "公共现金" : str(row, "externalChannelLabel")) || null)
                : kind === "principal_repayment_backfill"
                  ? (str(row, "accountNameSnapshot") || (str(row, "paymentChannel") === "public_cash" ? "公共现金" : str(row, "externalChannelLabel")) || null)
                  : kind === "fund_advance_receipt"
                    ? (str(row, "contributorNameSnapshot") || null)
                    : kind === "contract_legacy_debt_offset"
                      ? (str(row, "linkedCompanyNameSnapshot") || null)
                      : kind === "project_cash_return"
                        ? (str(row, "counterpartyName") || null)
                        : null;
      const receiptPayeeName =
        kind === "non_operating_income" || kind === "company_pool_receipt"
          ? (str(row, "accountNameSnapshot") || null)
          : kind === "outbound_loan_repayment"
            ? (str(row, "accountNameSnapshot") || str(row, "externalChannelLabel") || null)
            : kind === "offline_paid_backfill"
              ? (str(row, "payeeName") || null)
              : kind === "outbound_loan_backfill"
                ? (str(row, "borrowerNameSnapshot") || null)
                : kind === "principal_repayment_backfill"
                  ? (str(row, "actualPayeeName") || str(row, "contributorNameSnapshot") || null)
                  : kind === "fund_advance_receipt"
                    ? (str(row, "accountNameSnapshot") || null)
                    : kind === "bank_fee_registration"
                      ? "开户银行"
                      : kind === "contract_legacy_debt_offset"
                        ? (str(row, "supplierName") || null)
                        : kind === "project_cash_return"
                          ? (str(row, "linkedCompanyNameSnapshot") || null)
                          : null;
      return one(row, identity, {
        projectId: str(row, "projectId") || null,
        applicant: str(row, "createdByUserId"),
        code: str(row, "code") || title,
        payerName: receiptPayerName,
        payeeName: receiptPayeeName,
        roles: ["finance_director"],
        scope: "global",
        pending: state === "pending_review",
        approved: state === "confirmed",
        cancelled: ["cancelled", "reversed"].includes(state),
        participants: people(
          extraParticipantField ? str(row, extraParticipantField) : undefined,
          str(row, "confirmedByUserId"),
          str(row, "returnedByUserId"),
          str(row, "cancelledByUserId"),
          str(row, "reversedByUserId")
        ),
        history: [
          ...event(row, "confirmedByUserId", "confirmedAt", "复核确认", "reviewNote"),
          ...event(row, "returnedByUserId", "returnedAt", "退回修改", "returnReason"),
          ...event(row, "reversedByUserId", "reversedAt", "冲销", "reversalReason")
        ]
      });
    },
    { ...(extraWhere ?? {}), status: "pending_review" }
  );
}
const registeredFundTransfer = source("registered_fund_transfer", "资金账户转款确认", "registeredFundTransfer", {
  status: { in: ["pending_receipt", "rejected_held", "received", "returned", "cancelled"] }
}, async (db, row, identity) => {
  const state = str(row, "status");
  if (!["pending_receipt", "rejected_held", "received", "returned", "cancelled"].includes(state)) return null;
  const [destAccount, srcAccount, actions] = await Promise.all([
    get(db, "registeredFundAccount", str(row, "destinationAccountId")),
    get(db, "registeredFundAccount", str(row, "sourceAccountId")),
    many(db, "registeredFundTransferAction", { transferId: str(row, "id") })
  ]);
  const isRejectedHeld = state === "rejected_held";
  const targetAccount = isRejectedHeld ? srcAccount : destAccount;
  const roles: RoleKey[] = targetAccount && str(targetAccount, "kind") === "public_cash"
    ? ["comprehensive_director"]
    : ["finance_staff", "finance_director"];
  const result = one(row, identity, {
    projectId: null,
    applicant: str(row, "createdByUserId"),
    code: str(row, "evidenceReference") || "资金账户转款",
    roles,
    scope: "global",
    ...(isRejectedHeld ? { selectedUserIds: people(str(row, "createdByUserId")) } : {}),
    pending: ["pending_receipt", "rejected_held"].includes(state),
    approved: state === "received",
    cancelled: ["cancelled", "returned"].includes(state),
    participants: people(str(row, "createdByUserId"), ...actions.map(a => str(a, "actorUserId"))),
    history: actions.flatMap(a => event(
      a,
      "actorUserId",
      "createdAt",
      str(a, "action") === "confirm" ? "确认实收" : str(a, "action") === "reject" ? "驳回转款" : str(a, "action") || "转款操作"
    ))
  });
  const latestAction = actions.at(-1);
  if (latestAction) {
    result.updatedAt = new Date(Math.max(result.updatedAt.getTime(), newest(latestAction).getTime()));
  }
  return result;
}, { status: { in: ["pending_receipt", "rejected_held"] } });
const companyTransferOriginalDebtCorrection = source("company_transfer_original_debt_correction", "代付原债更正确认", "companyTransferOriginalDebtCorrection", {
  status: { in: ["pending", "confirmed", "superseded", "rejected"] }
}, async (db, row, identity) => {
  const rawState = str(row, "status");
  if (!["pending", "confirmed", "superseded", "rejected"].includes(rawState)) return null;
  const outgoingEventId = str(row, "outgoingEventId");
  let state = rawState;
  if (rawState === "pending" && outgoingEventId) {
    const confirmedSiblings = await many(
      db,
      "companyTransferOriginalDebtCorrection",
      { outgoingEventId, status: "confirmed" },
      { confirmedAt: "desc" }
    );
    if (
      confirmedSiblings.some(
        (sibling) =>
          str(sibling, "status") === "confirmed" &&
          str(sibling, "outgoingEventId") === outgoingEventId &&
          str(sibling, "id") !== str(row, "id")
      )
    ) {
      state = "superseded";
    }
  }
  const outgoingEvent = await get(db, "companyTransferEvent", outgoingEventId);
  const transfer = outgoingEvent ? await get(db, "companyTransfer", str(outgoingEvent, "transferId")) : null;
  return one(row, identity, {
    projectId: transfer ? str(transfer, "sourceProjectId") || null : null,
    applicant: str(row, "requestedByUserId"),
    code: transfer ? str(transfer, "code") || "代付原债更正" : "代付原债更正",
    payerName: transfer ? extractTransferPartyName(transfer.frozenParties, "source") : null,
    payeeName: transfer ? extractTransferPartyName(transfer.frozenParties, "destination") : null,
    roles: ["finance_director"],
    scope: "global",
    pending: state === "pending",
    approved: state === "confirmed",
    cancelled: state === "superseded",
    participants: people(str(row, "confirmedByUserId")),
    history: event(row, "confirmedByUserId", "confirmedAt", "原债更正确认")
  });
}, { status: "pending" });
const externalContractSeal = source("external_contract_seal", "对上合同用章确认", "externalContractApplication", {
  applicationType: "upward",
  status: { in: ["approved_pending_seal", "seal_approved_pending_archive", "pending_archive_confirm", "archived", "effective"] }
}, async (_db, row, identity) => {
  const state = str(row, "status");
  if (str(row, "applicationType") !== "upward" || !["approved_pending_seal", "seal_approved_pending_archive", "pending_archive_confirm", "archived", "effective"].includes(state)) return null;
  return one(row, identity, {
    projectId: str(row, "projectId") || null,
    applicant: str(row, "applicantUserId"),
    code: str(row, "applicationCode") || str(row, "contractName") || "对上合同用章",
    payerName: str(row, "affiliateNameSnapshot") || str(row, "companyEntityNameSnapshot") || null,
    payeeName: str(row, "counterpartyName") || null,
    roles: ["comprehensive_director"],
    scope: "global",
    pending: state === "approved_pending_seal",
    approved: state !== "approved_pending_seal",
    participants: people(str(row, "sealConfirmedByUserId")),
    history: event(row, "sealConfirmedByUserId", "sealConfirmedAt", "确认用章完成", "sealComment")
  });
}, { applicationType: "upward", status: "approved_pending_seal" });
const externalContractArchive = source("external_contract_archive", "表外/对上合同归档确认", "externalContractApplication", {
  status: { in: ["pending_archive_confirm", "archived", "effective"] }
}, async (_db, row, identity) => {
  const state = str(row, "status");
  if (!["pending_archive_confirm", "archived", "effective"].includes(state)) return null;
  return one(row, identity, {
    projectId: str(row, "projectId") || null,
    applicant: str(row, "applicantUserId"),
    handlers: people(str(row, "archiveUploadedByUserId")),
    code: str(row, "applicationCode") || str(row, "contractName") || "表外/对上合同归档",
    payerName: str(row, "affiliateNameSnapshot") || str(row, "companyEntityNameSnapshot") || null,
    payeeName: str(row, "counterpartyName") || null,
    roles: ["contract_director"],
    scope: "global_or_project",
    pending: state === "pending_archive_confirm",
    approved: ["archived", "effective"].includes(state),
    participants: people(str(row, "archiveUploadedByUserId"), str(row, "archiveConfirmedByUserId")),
    history: event(row, "archiveConfirmedByUserId", "archiveConfirmedAt", "归档确认")
  });
}, { status: "pending_archive_confirm" });
const externalContractPostApproval = source(
  "external_contract_post_approval",
  "表外/对上合同盖章与归档",
  "externalContractApplication",
  { status: { in: ["approved_pending_seal", "seal_approved_pending_archive", "pending_archive_confirm", "archived", "effective"] } },
  async (_db, row, identity) => {
    const state = str(row, "status");
    if (!["approved_pending_seal", "seal_approved_pending_archive", "pending_archive_confirm", "archived", "effective"].includes(state)) {
      return null;
    }
    const isUpward = str(row, "applicationType") === "upward";
    const isEffective = ["archived", "effective"].includes(state);
    const isPendingSeal = isUpward && state === "approved_pending_seal";
    const isPendingUpload = state === "seal_approved_pending_archive";
    const isPendingArchiveConfirm = state === "pending_archive_confirm";
    const history = [
      ...event(row, "sealConfirmedByUserId", "sealConfirmedAt", "确认用章完成", "sealComment", 0),
      ...event(row, "archiveUploadedByUserId", "archiveUploadedAt", "上传双方签章原件", undefined, 1),
      ...event(row, "archiveConfirmedByUserId", "archiveConfirmedAt", "归档确认", undefined, 2)
    ].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const result = one(row, identity, {
      projectId: str(row, "projectId") || null,
      applicant: str(row, "applicantUserId"),
      handlers: people(str(row, "applicantUserId"), str(row, "archiveUploadedByUserId")),
      code: str(row, "applicationCode") || str(row, "contractName") || "表外/对上合同",
      summary: str(row, "contractName") || str(row, "applicationCode") || "表外/对上合同",
      payerName: str(row, "affiliateNameSnapshot") || str(row, "companyEntityNameSnapshot") || null,
      payeeName: str(row, "counterpartyName") || null,
      targetPath: `/合同工作台/表外对上/${encodeURIComponent(str(row, "id"))}`,
      roles: isUpward ? ["comprehensive_director"] : ["contract_staff", "contract_director"],
      scope: isUpward ? "global" : "global_or_project",
      pending: !isEffective,
      approved: isEffective,
      participants: people(
        str(row, "applicantUserId"),
        str(row, "sealConfirmedByUserId"),
        str(row, "archiveUploadedByUserId"),
        str(row, "archiveConfirmedByUserId")
      ),
      history
    });
    result.title = isUpward ? "对上合同盖章与归档" : "表外合同盖章与归档";
    result.status = isEffective ? "approved" : "in_progress";
    result.currentNodeIndex = isEffective ? 3 : isPendingArchiveConfirm ? 2 : isPendingUpload ? 1 : 0;
    result.nodes = [
      isUpward
        ? {
            name: "综合部确认盖章",
            roleKeys: ["comprehensive_director"],
            scope: "global",
            historyActions: ["确认用章完成"],
            status: isPendingSeal ? "处理中" : "已通过"
          }
        : {
            name: "施工企业盖章（免我方用章）",
            roleKeys: [],
            scope: "global",
            historyActions: [],
            status: "已通过"
          },
      {
        name: "上传双方签章原件",
        roleKeys: ["contract_staff", "contract_director"],
        scope: "global_or_project",
        historyActions: ["上传双方签章原件"],
        status: isPendingSeal ? "未开始" : isPendingUpload ? "处理中" : "已通过"
      },
      {
        name: "合同部主管归档确认",
        roleKeys: ["contract_director"],
        scope: "global_or_project",
        historyActions: ["归档确认"],
        status: isEffective ? "已通过" : isPendingArchiveConfirm ? "处理中" : "未开始"
      }
    ];
    return result;
  },
  { status: { in: ["approved_pending_seal", "seal_approved_pending_archive", "pending_archive_confirm"] } },
  { excludeFromMergedList: true, overdueNodeIndexes: [1] }
);
const contractSignedChange = source("contract_signed_change", "已签合同补充协议复核", "contractSignedChange", {
  status: { in: ["pending_review", "approved", "rejected"] }
}, async (db, row, identity) => {
  const state = str(row, "status");
  if (!["pending_review", "approved", "rejected"].includes(state)) return null;
  const contract = await get(db, "contract", str(row, "contractId"));
  if (!contract) return null;
  const contractVersion = await resolveContractPartyVersion(
    db,
    str(row, "contractId"),
    str(row, "contractVersionId")
  );
  return one(row, identity, {
    projectId: str(contract, "projectId") || null,
    applicant: str(row, "submittedByUserId"),
    handlers: people(str(contract, "ownerUserId")),
    code: str(contract, "code") || str(contract, "name") || "补充协议",
    payerName: contractPartyAName(contract, contractVersion),
    payeeName: str(contract, "counterparty") || null,
    amountCents: extractRowAmountCents({ amountDeltaYuan: row.amountDeltaYuan }),
    roles: ["contract_director"],
    scope: "global_or_project",
    pending: state === "pending_review",
    approved: state === "approved",
    participants: people(str(row, "reviewedByUserId"), str(contract, "ownerUserId")),
    history: event(row, "reviewedByUserId", "reviewedAt", state === "rejected" ? "补充协议驳回" : "补充协议复核通过", "reviewReason")
  });
}, { status: "pending_review" });
const signedContractSettlement = source("signed_contract_settlement", "已签合同结算复核", "signedContractSettlement", {
  state: { in: ["pending_review", "confirmed", "returned"] }
}, async (_db, row, identity) => {
  const state = str(row, "state");
  if (!["pending_review", "confirmed", "returned"].includes(state)) return null;
  const result = one({ ...row, status: state }, identity, {
    projectId: str(row, "projectId") || null,
    applicant: str(row, "ownerUserId"),
    code: str(row, "number") || "已签合同结算",
    roles: ["contract_director"],
    scope: "global_or_project",
    pending: state === "pending_review",
    approved: state === "confirmed",
    participants: people(str(row, "reviewedByUserId")),
    history: event(row, "reviewedByUserId", "reviewedAt", state === "returned" ? "结算退回" : "结算复核通过", "reviewReason")
  });
  result.requiresActiveProject = true;
  return result;
}, { state: "pending_review" });
const publicCashHandover = source("public_cash_handover", "公共现金交接确认", "publicCashHandover", {}, async (db, row, identity) => {
  const state = str(row, "status");
  const [receiptRow, account] = await Promise.all([
    findUniqueWhere(db, "publicCashHandoverReceipt", { handoverId: str(row, "id") }),
    state === "pending" || !state ? get(db, "registeredFundAccount", str(row, "accountId")) : Promise.resolve(null)
  ]);
  const withdrawn = state === "withdrawn";
  const superseded =
    state === "superseded" ||
    (!withdrawn &&
      !receiptRow &&
      (state === "pending" || !state) &&
      account !== null &&
      typeof account.writeRevision === "number" &&
      typeof row.startedRevision === "number" &&
      account.writeRevision > row.startedRevision);
  const approved = state === "confirmed" || state === "awaiting_reconciliation" || (!state && Boolean(receiptRow));
  const pending = !approved && !withdrawn && !superseded && (state === "pending" || !state) && !receiptRow;
  const result = one(row, identity, {
    projectId: null,
    applicant: str(row, "startedByUserId") || str(row, "fromCustodianId"),
    code: str(row, "evidenceReference") || "公共现金交接",
    roles: ["comprehensive_director"],
    scope: "global",
    selectedUserIds: people(str(row, "toCustodianId")),
    pending,
    approved,
    cancelled: withdrawn || superseded,
    participants: people(
      str(row, "fromCustodianId"),
      str(row, "toCustodianId"),
      str(row, "withdrawnByUserId"),
      receiptRow ? str(receiptRow, "confirmedByUserId") : undefined
    ),
    history: [
      ...(receiptRow ? event(receiptRow, "confirmedByUserId", "createdAt", "确认接收公共现金") : []),
      ...(withdrawn ? event(row, "withdrawnByUserId", "withdrawnAt", "发起人撤回", "withdrawReason") : [])
    ].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
  });
  if (receiptRow) {
    result.updatedAt = new Date(Math.max(result.updatedAt.getTime(), newest(receiptRow).getTime()));
  }
  return result;
}, { status: "pending", receipt: null });
const operatingCostAttribution = source("operating_cost_attribution", "经营成本归属确认", "operatingCostAttributionConfirmation", {
  status: { in: ["pending_review", "confirmed", "returned"] }
}, async (_db, row, identity) => {
  const state = str(row, "status");
  if (!["pending_review", "confirmed", "returned"].includes(state)) return null;
  return one(row, identity, {
    projectId: str(row, "projectId") || null,
    applicant: str(row, "requestedByUserId"),
    code: str(row, "companyNameSnapshot") || "经营成本归属",
    payerName: str(row, "companyNameSnapshot") || null,
    roles: ["finance_director"],
    scope: "global_or_project",
    pending: state === "pending_review",
    approved: state === "confirmed",
    participants: people(str(row, "reviewedByUserId")),
    history: event(row, "reviewedByUserId", "reviewedAt", state === "returned" ? "退回" : "复核确认", "reviewReason")
  });
}, { status: "pending_review" });
const paymentExecutionCorrection = source("payment_execution_correction", "实付更正确认", "paymentExecutionCorrection", {
  status: { in: ["pending_confirm", "confirmed", "rejected", "cancelled", "voided"] }
}, async (db, row, identity) => {
  const state = str(row, "status");
  if (!["pending_confirm", "confirmed", "rejected", "cancelled", "voided"].includes(state)) return null;
  const paymentRequestId = str(row, "paymentRequestId");
  const payment = paymentRequestId ? await get(db, "paymentRequest", paymentRequestId) : null;
  const correctedAmount = typeof row.correctedAmountCents === "bigint" ? row.correctedAmountCents : null;
  return one(row, identity, {
    projectId: str(row, "projectId") || null,
    applicant: str(row, "requestedByUserId"),
    code: payment ? str(payment, "code") || "实付更正" : "实付更正",
    roles: ["finance_director"],
    scope: "global",
    pending: state === "pending_confirm",
    approved: state === "confirmed",
    cancelled: ["cancelled", "voided"].includes(state),
    participants: people(str(row, "confirmedByUserId"), str(row, "rejectedByUserId")),
    amountCents: correctedAmount,
    targetPath: paymentRequestId
      ? `/付款管理/${encodeURIComponent(paymentRequestId)}?tab=execution&correctionId=${encodeURIComponent(str(row, "id"))}`
      : "/更正中心",
    history: [
      ...event(row, "confirmedByUserId", "confirmedAt", "实付更正确认", "reviewNote"),
      ...event(row, "rejectedByUserId", "rejectedAt", "实付更正驳回", "rejectionReason")
    ]
  });
}, { status: "pending_confirm" });
const ownerContractSupplement = source("owner_contract_supplement", "业主主合同补充协议确认", "projectOwnerContractSupplement", {
  status: { in: ["pending_confirm", "effective", "confirmed", "returned", "withdrawn", "voided"] }
}, async (_db, row, identity) => {
  const state = str(row, "status");
  if (!["pending_confirm", "effective", "confirmed", "returned", "withdrawn", "voided"].includes(state)) return null;
  return one(row, identity, {
    projectId: str(row, "projectId") || null,
    applicant: str(row, "recordedByUserId"),
    code: str(row, "supplementCode") || str(row, "supplementName") || "业主补充协议",
    roles: ["contract_director"],
    scope: "global_or_project",
    pending: state === "pending_confirm" && !date(row, "voidedAt"),
    approved: ["effective", "confirmed"].includes(state) && !date(row, "voidedAt"),
    cancelled: Boolean(date(row, "voidedAt")) || ["withdrawn", "voided"].includes(state),
    participants: people(str(row, "confirmedByUserId"), str(row, "returnedByUserId")),
    history: [
      ...event(row, "confirmedByUserId", "confirmedAt", "确认生效"),
      ...event(row, "returnedByUserId", "returnedAt", "退回", "returnReason")
    ]
  });
}, { status: "pending_confirm", voidedAt: null });
const fundMovement = source("fund_movement", "跨项目资金流动确认", "fundMovement", {
  OR: [
    { status: { in: ["submitted", "confirmed", "returned", "cancelled"] } },
    {
      status: "abandoned",
      OR: [
        { submittedAt: { not: null } },
        { submittedByUserId: { not: null } },
        { lastWithdrawnAt: { not: null } },
        { lastWithdrawnByUserId: { not: null } },
        { confirmedAt: { not: null } }
      ]
    }
  ]
}, async (_db, row, identity) => {
  const state = str(row, "status");
  if (!["submitted", "confirmed", "returned", "cancelled", "abandoned"].includes(state)) return null;
  if (
    state === "abandoned" &&
    !date(row, "submittedAt") &&
    !str(row, "submittedByUserId") &&
    !date(row, "lastWithdrawnAt") &&
    !str(row, "lastWithdrawnByUserId") &&
    !date(row, "confirmedAt")
  ) {
    return null;
  }
  return one(row, identity, {
    projectId: str(row, "sourceProjectId") || str(row, "beneficiaryProjectId") || null,
    applicant: str(row, "submittedByUserId") || str(row, "createdByUserId"),
    code: str(row, "kind") || "跨项目资金流动",
    roles: ["finance_director"],
    scope: "global",
    pending: state === "submitted",
    approved: state === "confirmed",
    cancelled: state === "cancelled" || state === "abandoned",
    participants: people(
      str(row, "createdByUserId"),
      str(row, "submittedByUserId"),
      str(row, "confirmedByUserId"),
      str(row, "lastWithdrawnByUserId"),
      str(row, "abandonedByUserId")
    ),
    history: [
      ...event(row, "confirmedByUserId", "confirmedAt", "确认资金流动"),
      ...event(row, "abandonedByUserId", "abandonedAt", "发起人放弃", "abandonReason")
    ].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
  });
}, null);
function takeoverRowsSnapshotFromRaw(rows: readonly Row[]): string {
  const ordered = [...rows].sort((left, right) => {
    const leftNo = typeof left.rowNo === "number" ? left.rowNo : 0;
    const rightNo = typeof right.rowNo === "number" ? right.rowNo : 0;
    return leftNo !== rightNo ? leftNo - rightNo : str(left, "id").localeCompare(str(right, "id"));
  });
  return fingerprint({
    rows: ordered.map((row) => ({
      id: str(row, "id"),
      revision: typeof row.revision === "number" ? row.revision : 1,
      values: row.valuesSnapshot
    }))
  });
}

function takeoverSnapshotFingerprint(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const fp = (value as Record<string, unknown>).fingerprint;
  return typeof fp === "string" ? fp : undefined;
}

const operatingTakeoverBatch = source("operating_takeover_batch", "项目历史费用批次确认", "operatingTakeoverBatch", {
  status: { in: ["under_review", "activated", "cancelled"] },
  sceneKeys: { array_contains: [HISTORICAL_EXPENSE_SCENE_KEY] }
}, async (db, row, identity) => {
  const state = str(row, "status");
  if (!["under_review", "activated", "cancelled"].includes(state)) return null;
  const batchId = str(row, "id");
  const projectId = str(row, "projectId") || null;
  const [confirmations, batchRows] = await Promise.all([
    many(db, "operatingTakeoverConfirmation", { batchId }, { confirmedAt: "asc" }),
    many(db, "operatingTakeoverRow", { batchId }, { rowNo: "asc" })
  ]);
  if (!isHistoricalExpenseTakeoverBatch(batchRows, row.sceneKeys)) return null;
  const currentSnapshot = batchRows.length > 0 ? takeoverRowsSnapshotFromRaw(batchRows) : null;
  const confirmedProfessions = new Set(
    currentSnapshot
      ? confirmations
          .filter((c) => takeoverSnapshotFingerprint(c.snapshot) === currentSnapshot)
          .map((c) => str(c, "profession"))
      : []
  );
  const pendingRoles: RoleKey[] = confirmedProfessions.has("finance") ? [] : ["finance_director"];
  return one(row, identity, {
    projectId,
    applicant: str(row, "createdByUserId"),
    code: str(row, "batchNo") || "历史费用批次",
    roles: pendingRoles.length > 0 ? pendingRoles : ["finance_director"],
    scope: "global_or_project",
    pending: state === "under_review",
    approved: state === "activated",
    cancelled: state === "cancelled",
    targetPath: projectId
      ? `/历史费用核实入账?projectId=${encodeURIComponent(projectId)}&recordId=${encodeURIComponent(batchId)}`
      : `/历史费用核实入账?recordId=${encodeURIComponent(batchId)}`,
    participants: people(str(row, "activatedByUserId"), ...confirmations.map(c => str(c, "confirmedByUserId"))),
    history: [
      ...confirmations.flatMap(c => event(c, "confirmedByUserId", "confirmedAt", str(c, "profession") === "contract" ? "合同侧确认" : "财务侧确认")),
      ...event(row, "activatedByUserId", "activatedAt", "批次激活")
    ]
  });
}, {
  status: "under_review",
  sceneKeys: { array_contains: [HISTORICAL_EXPENSE_SCENE_KEY] }
});
const companyHistoryExpenseBatch = source("company_history_expense_batch", "公司历史费用批次复核", "companyHistoryExpenseBatch", {
  OR: [
    { status: { in: ["under_review", "partially_activated", "activated"] } },
    {
      status: "abandoned",
      OR: [
        { withdrawnAt: { not: null } },
        { withdrawnByUserId: { not: null } },
        { confirmedAt: { not: null } },
        { activatedAt: { not: null } }
      ]
    }
  ]
}, async (_db, row, identity) => {
  const state = str(row, "status");
  if (state === "draft") return null;
  const abandoned = state === "abandoned";
  if (
    abandoned &&
    !date(row, "withdrawnAt") &&
    !str(row, "withdrawnByUserId") &&
    !date(row, "confirmedAt") &&
    !date(row, "activatedAt")
  ) {
    return null;
  }
  const revision = typeof row.revision === "number" ? row.revision : null;
  const confirmedRevision = typeof row.confirmedRevision === "number" ? row.confirmedRevision : null;
  const hasUnconfirmedRevision =
    revision !== null && (confirmedRevision === null || confirmedRevision < revision);
  const pendingPartial = state === "partially_activated" && hasUnconfirmedRevision;
  const fullyActivated = state === "activated";
  const confirmed =
    !abandoned &&
    !pendingPartial &&
    (fullyActivated ||
      state === "partially_activated" ||
      Boolean(date(row, "activatedAt")) ||
      (revision !== null && confirmedRevision !== null && confirmedRevision >= revision));
  return one(row, identity, {
    projectId: null,
    applicant: str(row, "createdByUserId"),
    code: str(row, "batchNo") || "公司历史费用批次",
    roles: ["finance_director"],
    scope: "global",
    pending: !confirmed && !abandoned,
    approved: confirmed,
    cancelled: abandoned,
    participants: people(str(row, "confirmedByUserId"), str(row, "abandonedByUserId")),
    history: [
      ...event(row, "confirmedByUserId", "confirmedAt", "批次复核确认"),
      ...(abandoned ? event(row, "abandonedByUserId", "abandonedAt", "发起人放弃", "abandonReason") : [])
    ].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
  });
}, { status: { in: ["under_review", "partially_activated"] } });
export const SOURCES: readonly IndependentReviewSource[] = [
  employeeRegistration, economicReview,
  ledgerConfirmation("contract_bank_verification","银行流水核验","contractBankVerificationRequest","finance_director","global","contract.bank_verification"),
  ledgerConfirmation("contract_proxy_execution","代付及往来确认","contractProxyExecution","finance_director","global_or_project","contract.proxy_execution"),
  ledgerConfirmation("upward_contract_amount_revision","对上合同金额修订","upwardContractAmountRevision","contract_director","global_or_project","contract.upward_amount"),
  ledgerConfirmation("upward_receipt_match","对上到账核销","upwardReceiptMatch","finance_director","global_or_project","contract.receipt_match"),
  fundHistoricalReceipt("project_cash_return", "项目现金回流复核", "projectCashReturnRegistration", "custodianUserId"),
  fundHistoricalReceipt("fund_advance_receipt", "垫资/借款收款复核", "registeredFundAdvanceReceipt", "custodianUserId"),
  fundHistoricalReceipt("non_operating_income", "营业外收入复核", "nonOperatingIncomeRegistration", "custodianUserId"),
  fundHistoricalReceipt("offline_paid_backfill", "线下已付补录复核", "offlinePaidBackfillRecord", "loanBorrowerUserId"),
  fundHistoricalReceipt("principal_repayment_backfill", "已归还本金补录复核", "principalRepaymentBackfillRecord", "custodianUserId"),
  fundHistoricalReceipt("bank_fee_registration", "公司银行扣费复核", "bankFeeRegistration"),
  fundHistoricalReceipt("outbound_loan_backfill", "对外出借补录复核", "outboundLoan", "custodianUserId", { entryMode: "backfill" }),
  fundHistoricalReceipt("outbound_loan_repayment", "对外出借收回本金复核", "outboundLoanRepayment", "custodianUserId"),
  fundHistoricalReceipt("loan_bilateral_offset", "双向显式互抵复核", "loanBilateralOffsetRecord"),
  fundHistoricalReceipt("contract_legacy_debt_offset", "老项目旧欠抵扣复核", "contractLegacyDebtOffset"),
  fundHistoricalReceipt("company_pool_receipt", "公司统筹入账复核", "companyPoolReceipt", "custodianUserId"),
  registeredFundTransfer, companyTransferOriginalDebtCorrection,
  externalContractSeal, externalContractArchive, externalContractPostApproval,
  contractSignedChange, signedContractSettlement,
  publicCashHandover, operatingCostAttribution, paymentExecutionCorrection, ownerContractSupplement,
  fundMovement,
  operatingTakeoverBatch, companyHistoryExpenseBatch,
  seal, contractArchive, contractPostApproval, settlementArchive, receipt, tax, takeover, takeoverBatch, takeoverSide("contract"), takeoverSide("finance"), correction, abnormal, repayment,
  invoice("no_invoice", "noInvoiceConfirmation", "无票据确认"), invoice("invoice_exception", "invoiceExceptionConfirmation", "票据例外确认"),
  fact("upstream_fund", "projectUpstreamFundFact", "上游资金信息确认", ["finance_director"], "counterpartyName"),
  fact("affiliate_contract", "projectAffiliateContractFact", "施工企业合同信息确认", ["contract_director"], "externalContractReference"),
  fact("affiliate_settlement", "projectAffiliateSettlementFact", "施工企业结算信息确认", ["contract_director"], "periodLabel"),
  fact("affiliate_payment", "projectAffiliatePaymentFact", "施工企业付款信息确认", ["finance_director"], "externalPaymentReference"),
  fact("affiliate_company_contract", "projectAffiliateCompanyContract", "挂靠公司合同确认", ["contract_director"], "contractReference"),
  fact("upstream_settlement", "projectUpstreamSettlement", "上游结算确认", ["contract_director"], "periodLabel"),
  fact("owner_contract", "projectOwnerContract", "业主主合同确认", ["contract_director"], "contractCode"),
  template("contract_template", "contractBusinessTemplateVersion", "合同模板发布审核", "contractBusinessTemplate", "templateId", ["contract_director"], false),
  template("layout_template", "contractLayoutTemplateVersion", "版式模板发布审核", "contractLayoutTemplate", "layoutTemplateId", ["contract_director"], true),
  template("standard_clause", "standardClauseVersion", "标准条款发布审核", "standardClause", "clauseId", ["contract_director"], false)
];
// SQL identifiers are trusted constants, never derived from the client-provided kind or ID.
export const INDEPENDENT_REVIEW_LOCK_TABLES = [
  "Project", "EmployeeRegistration", "ContractEconomicReview", "ContractBankVerificationRequest", "ContractProxyExecution", "UpwardContractAmountRevision", "UpwardReceiptMatch",
  "ContractVersion", "ContractSealTask", "ContractV2ArchiveReview", "Settlement", "SpotProcurement", "SpotProcurementReceipt",
  "ContractTaxFactRevision", "ContractTakeover", "ContractTakeoverBatch", "ContractTakeoverCorrection",
  "SpotProcurementAbnormalTermination", "EmployeeLoanRepayment", "NoInvoiceConfirmation",
  "InvoiceExceptionConfirmation", "ProjectUpstreamFundFact", "ProjectAffiliateContractFact",
  "ProjectAffiliateSettlementFact", "ProjectAffiliatePaymentFact", "ProjectAffiliateCompanyContract",
  "ProjectUpstreamSettlement", "ProjectOwnerContract", "ContractBusinessTemplateVersion",
  "ContractLayoutTemplateVersion", "StandardClauseVersion",
  "ProjectCashReturnRegistration", "RegisteredFundAdvanceReceipt", "NonOperatingIncomeRegistration",
  "OfflinePaidBackfillRecord", "PrincipalRepaymentBackfillRecord", "BankFeeRegistration", "OutboundLoan", "OutboundLoanRepayment", "LoanBilateralOffsetRecord", "ContractLegacyDebtOffset", "CompanyPoolReceipt", "RegisteredFundTransfer", "CompanyTransferOriginalDebtCorrection",
  "ExternalContractApplication", "ContractSignedChange", "SignedContractSettlement",
  "PublicCashHandover", "OperatingCostAttributionConfirmation", "PaymentExecutionCorrection",
  "ProjectOwnerContractSupplement",
  "FundMovement",
  "OperatingTakeoverBatch", "CompanyHistoryExpenseBatch"
] as const;
