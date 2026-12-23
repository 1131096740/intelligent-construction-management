import { fundReviewNodes, FUND_REVIEW_BUSINESS_TYPE } from "../fund-account-duty";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { hashSync } from "bcryptjs";
import { Prisma } from "@prisma/client";

type Row = Record<string, unknown>;
type Args = { where?: Row; data?: Row; orderBy?: Row; include?: Row };
function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === "OR") return (value as Row[]).some(branch => matches(row, branch));
    if (key === "AND") return (value as Row[]).every(branch => matches(row, branch));
    if (value && typeof value === "object" && !(value instanceof Date)) {
      const condition = value as Row;
      if (Array.isArray(condition.path) && "equals" in condition) return condition.path.reduce<unknown>((value, key) => value && typeof value === "object" ? (value as Row)[String(key)] : undefined, row[key]) === condition.equals;
      if ("in" in condition) return (condition.in as unknown[]).includes(row[key]);
      if ("not" in condition) return row[key] !== condition.not;
      if ("lte" in condition) return new Date(row[key] as string).getTime() <= new Date(condition.lte as string).getTime();
      if ("gt" in condition) return new Date(row[key] as string).getTime() > new Date(condition.gt as string).getTime();
    }
    return row[key] === value;
  });
}

/** Deterministic persistence adapter for public HTTP and actual local-browser tests.
 * Never opens a database, object store, bank connection or SMS gateway. */
export function createFundAccountSyntheticDb() {
  let conflictNextTransaction = false;
  let balanceRoundMode = "controlled";
  let nextXid = 0;
  const correctionBinding = new AsyncLocalStorage<{ xid: string; proof?: string; readOnly?: boolean }>();
  const tables: Record<string, Row[]> = {
    companyEntity: [{ id: "company-a", name: "甲公司", isActive: true }, { id: "company-b", name: "乙公司", isActive: true }],
    project: [{ id: "project-a", name: "甲项目", isActive: true }],
    registeredFundAccount: [], fundAccountBalanceRegistration: [], fundAccountSourceBatch: [], auditLog: [], approvalInstance: [], approvalActionLog: [], approvalDelegation: []
  };
  for (const model of Prisma.dmmf.datamodel.models) tables[model.name[0].toLowerCase() + model.name.slice(1)] ??= [];
  const roles: Record<string, string> = { finance: "finance_staff", director: "finance_director", accountant: "finance_accountant", keeper: "comprehensive_director", admin: "super_admin", employee: "employee", project_finance: "finance_staff", delegate: "employee", other_director: "finance_director" };
  const initialRoles = { ...roles };
  const passwordHash = hashSync("Synthetic15Password!", 4);
  let failAudit = false;
  const missingSignatures = new Set<string>();
  const inactiveUsers = new Set<string>();
  const sessionVersions = new Map<string, number>();
  const delegate = (table: string) => ({
    findMany: async (args: Args = {}) => {
      let rows = tables[table].filter(row => matches(row, args.where));
      if (args.orderBy) {
        const [key, direction] = Object.entries(args.orderBy)[0];
        rows = [...rows].sort((a, b) => {
          const left = a[key]; const right = b[key];
          const leftValue = left instanceof Date ? left.toISOString() : String(left);
          const rightValue = right instanceof Date ? right.toISOString() : String(right);
          return leftValue.localeCompare(rightValue, "zh") * (direction === "desc" ? -1 : 1);
        });
      }
      return rows.map(row => {
        if (table === "registeredFundAccount" && (args.include?.registrations || args.include?.publicCashCustody)) {
          return {
            ...row,
            ...(args.include?.registrations ? { registrations: tables.fundAccountBalanceRegistration.filter(r => r.accountId === row.id).map(r => ({ ...r, sources: tables.fundAccountSourceBatch.filter(s => s.registrationId === r.id) })) } : {}),
            ...(args.include?.publicCashCustody ? { publicCashCustody: tables.publicCashCustody.find(c => c.accountId === row.id) ?? null } : {})
          };
        }
        if (table === "fundAccountBalanceRegistration" && args.include?.sources) return { ...row, sources: tables.fundAccountSourceBatch.filter(s => s.registrationId === row.id) };
        return { ...row };
      });
    },
    findFirst: async (args: Args = {}) => (await delegate(table).findMany(args))[0] ?? null,
    count: async (args: Args = {}) => tables[table].filter(row => matches(row, args.where)).length,
    findUnique: async (args: Args) => {
      const row = tables[table].find(row => matches(row, args.where));
      return row ? { ...row, ...(args.include?.sources ? { sources: tables.fundAccountSourceBatch.filter(s => s.registrationId === row.id) } : {}) } : null;
    },
    create: async (args: Args) => {
      if (table === "auditLog" && failAudit) throw new Error("synthetic audit persistence failure");
      const data = args.data!;
      if (tables[table].some(row => (data.scopeKey && row.scopeKey === data.scopeKey) || (data.idempotencyKey && row.idempotencyKey === data.idempotencyKey) || (table === "fundAccountBalanceRegistration" && row.accountId === data.accountId && row.version === data.version))) {
        throw new Prisma.PrismaClientKnownRequestError("synthetic unique constraint", { code: "P2002", clientVersion: "synthetic" });
      }
      const row = { id: randomUUID(), createdAt: new Date(), ...(table === "approvalDelegation" ? { enabled: true } : {}), ...data };
      if (table === "fundAccountBalanceRegistration" && data.kind === "correction" && !data.approvalInstanceId) {
        const audit = tables.auditLog.find(item => item.businessId === row.id && item.action === "fund_account.correction.request");
        if (!audit || audit.actorUserId !== data.createdByUserId) throw new Error("Synthetic correction request evidence missing");
        const roundId = randomUUID();
        const binding = correctionBinding.getStore()!;
        const key = Buffer.from(process.env.FUND_BALANCE_CORRECTION_WITNESS_KEY!, "hex");
        try {
          const fields = ["fund_balance_correction_recipient_locks_v1", "synthetic", "synthetic",
            binding.xid, "1", row.id, roundId];
          binding.proof = createHmac("sha256", key)
            .update(fields.map(value => Buffer.from(value).toString("hex")).join(":")).digest("hex");
        } finally {
          key.fill(0);
        }
        tables.approvalInstance.push({ id: roundId, flowType: "fund_account_balance_correction", businessType: FUND_REVIEW_BUSINESS_TYPE,
          businessId: row.id, applicantUserId: data.createdByUserId, status: "approval_pending",
          currentNodeIndex: 0, frozenNodes: fundReviewNodes(), createdAt: new Date(), updatedAt: new Date() });
        tables[table].push({ ...row, approvalInstanceId: roundId });
        return { ...row, approvalInstanceId: roundId };
      }
      tables[table].push(row);
      return { ...row };
    },
    update: async (args: Args) => {
      const index = tables[table].findIndex(row => matches(row, args.where));
      if (index < 0) throw new Error("Synthetic row not found");
      tables[table][index] = { ...tables[table][index], ...args.data };
      return { ...tables[table][index] };
    },
    updateMany: async (args: Args) => {
      let count = 0;
      tables[table] = tables[table].map(row => {
        if (!matches(row, args.where)) return row;
        count++;
        const next = { ...row };
        for (const [key, value] of Object.entries(args.data ?? {})) {
          if (value && typeof value === "object" && "increment" in value) {
            next[key] = Number(next[key] ?? 0) + Number((value as { increment: number }).increment);
          } else {
            next[key] = value;
          }
        }
        return next;
      });
      return { count };
    },
    deleteMany: async (args: Args = {}) => {
      const before = tables[table].length;
      tables[table] = tables[table].filter(row => !matches(row, args.where));
      return { count: before - tables[table].length };
    }
  });
  const db = {
    ...Object.fromEntries(Object.keys(tables).map(table => [table, delegate(table)])),
    user: {
      findMany: async ({ where }: Args = {}) => Object.keys(roles).map(id => ({ id, name: id === "director" ? "财务主管" : id === "delegate" ? "代办同事" : "合成人员", isActive: !inactiveUsers.has(id) })).filter(row => matches(row, where)),
      findUnique: async ({ where }: Args) => roles[String(where?.id)] ? ({ id: where?.id, name: where?.id === "director" ? "财务主管" : where?.id === "delegate" ? "代办同事" : "合成人员", phone: null, isActive: !inactiveUsers.has(String(where?.id)), sessionVersion: sessionVersions.get(String(where?.id)) ?? 0, passwordHash }) : null
    },
    userPosition: { count: async ({ where }: Args = {}) => Object.entries(roles).map(([userId, role]) => ({ userId, positionId: role, projectId: userId === "project_finance" ? "project-a" : null })).filter(row => matches(row, where)).length, findMany: async ({ where }: Args) => Object.entries(roles).map(([userId, role]) => ({ userId, positionId: role, projectId: userId === "project_finance" ? "project-a" : null })).filter(row => matches(row, where)) },
    position: { findUnique: async ({ where }: Args) => [...new Set(Object.values(roles))].map(id => ({ id, key: id })).find(row => matches(row, where)) ?? null, findMany: async ({ where }: Args) => [...new Set(Object.values(roles))].map(id => ({ id, key: id })).filter(row => matches(row, where)) },
    $connect: async () => undefined,
    $executeRaw: async (query: Prisma.Sql | TemplateStringsArray) => {
      const sql = Array.isArray(query) ? query.join("?") : (query as Prisma.Sql).sql;
      if (/\bSET\s+TRANSACTION\s+READ\s+ONLY\b/iu.test(sql)) {
        const store = correctionBinding.getStore();
        if (store) store.readOnly = true;
        return 0;
      }
      throw new Error("合成数据库收到未支持的只读或写执行语句");
    },
    $queryRaw: async (query: Prisma.Sql | TemplateStringsArray, ...values: unknown[]) => {
      const sql = Array.isArray(query) ? query.join("?") : (query as Prisma.Sql).sql;
      const store = correctionBinding.getStore();
      if (store?.readOnly) {
        const lockMatch = /\bFOR\s+(?:NO\s+KEY\s+)?(?:UPDATE|KEY\s+SHARE|SHARE)\b/iu.exec(sql);
        if (lockMatch) {
          throw new Prisma.PrismaClientKnownRequestError(
            `Raw query failed. Code: \`25006\`. Message: \`ERROR: cannot execute SELECT ${lockMatch[0].toUpperCase()} in a read-only transaction\``,
            { code: "P2010", clientVersion: "synthetic", meta: { code: "25006" } }
          );
        }
      }
      const id = String(Array.isArray(query) ? values[0] : (query as Prisma.Sql).values[0]);
      if (sql.includes("WITH new_key AS (")) return [{mode: balanceRoundMode}];
      if (sql.includes("pg_current_xact_id()::text AS xid")) return [{
        database: "synthetic", role: "synthetic", xid: correctionBinding.getStore()!.xid, backend: "1",
        expires: String(Math.floor(Date.now() / 1000) + 30),
      }];
      if (sql.includes("current_setting('jg.fund_balance_correction_recipient_locks'")) {
        return [{proof: correctionBinding.getStore()?.proof ?? null}];
      }
      if (sql.includes("set_config('jg.fund_balance_correction_witness'")) return [];
      if (sql.includes('SELECT p."key" FROM "UserPosition"')) return roles[id] && !inactiveUsers.has(id) && id !== "project_finance" ? [{ key: roles[id] }] : [];
      if (sql.includes('SELECT DISTINCT up."projectId"')) return id === "project_finance" ? [{ projectId: "project-a" }] : [];
      if (sql.includes('FROM "HandwrittenSignatureVersion"')) return missingSignatures.has(id) ? [] : [{ id: `signature-version:${id}`, fileId: `signature-file:${id}`, contentSha256: createHash("sha256").update(`synthetic-signature:${id}`).digest("hex") }];
      if (sql.includes('FROM "FileObject"')) {
        const actor = id.replace("signature-file:", "");
        return [{ id, contentSha256: createHash("sha256").update(`synthetic-signature:${actor}`).digest("hex"), storageStatus: "active" }];
      }
      if (sql.includes('FROM "UserPosition"')) return []; // Synthetic adapter does not claim real row-lock acceptance.
      if (sql.includes('FROM "ApprovalDelegation"')) return tables.approvalDelegation.filter(row => row.id === id);
      if (sql.includes('FROM "ApprovalInstance"')) return tables.approvalInstance.filter(row => row.id === id);
      if (sql.includes('FROM "FundAccountBalanceRegistration"')) return tables.fundAccountBalanceRegistration.filter(row => row.id === id);
      if (sql.includes('FROM "User"')) return roles[id] ? [{ id, name: id === "director" ? "财务主管" : id === "delegate" ? "代办同事" : "合成人员", isActive: !inactiveUsers.has(id) }] : [];
      throw new Error("Synthetic database received an unexpected SQL boundary query");
    },
    projectMember: { findMany: async () => [] },
    projectRosterMember: {
      ...delegate("projectRosterMember"),
      groupBy: async ({ by, where }: { by: ["projectId"]; where?: Row }) => {
        if (by.length !== 1 || by[0] !== "projectId") throw new Error("Unsupported synthetic roster grouping");
        const rows = tables.projectRosterMember.filter(row => matches(row, where));
        return [...new Set(rows.map(row => row.projectId))].map(projectId => ({ projectId }));
      }
    },
    $transaction: async <T>(run: (client: unknown) => Promise<T>) => {
      if (conflictNextTransaction) { conflictNextTransaction = false; throw new Prisma.PrismaClientKnownRequestError("synthetic committed transaction conflict", {code:"P2034",clientVersion:"synthetic"}); }
      const snapshot = Object.fromEntries(Object.entries(tables).map(([key, rows]) => [key, rows.map(row => ({ ...row }))]));
      try { return await correctionBinding.run({xid: String(++nextXid)}, () => run(db)); }
      catch (error) { Object.assign(tables, snapshot); throw error; }
    }
  };
  return { prisma: db, setBalanceRoundMode(value: "legacy" | "controlled" | "unknown") { balanceRoundMode = value; }, conflictNextTransaction() { conflictNextTransaction = true; }, reset() { balanceRoundMode = "controlled"; for (const key of ["registeredFundAccount", "fundAccountBalanceRegistration", "fundAccountSourceBatch", "auditLog", "approvalInstance", "approvalActionLog", "approvalDelegation"]) tables[key] = []; conflictNextTransaction = false; failAudit = false; missingSignatures.clear(); inactiveUsers.clear(); sessionVersions.clear(); Object.assign(roles, initialRoles); }, setSessionVersion(actor: string, version: number) { sessionVersions.set(actor, version); }, setSignature(actor: string, present: boolean) { if (present) missingSignatures.delete(actor); else missingSignatures.add(actor); }, setActive(actor: string, active: boolean) { if (active) inactiveUsers.delete(actor); else inactiveUsers.add(actor); }, setRole(actor: string, role: string) { roles[actor] = role; }, failAudit(value: boolean) { failAudit = value; } };
}
