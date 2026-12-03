import { Injectable, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { Prisma, PrismaClient } from "@prisma/client";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const dedicatedParameters = new Set([
  "schema", "connection_limit", "sslmode", "sslaccept", "sslcert",
  "application_name", "connect_timeout", "pool_timeout"
]);

function connection(value: string | undefined) {
  if (!value || /\s/u.test(value)) return;
  try {
    const url = new URL(value);
    const role = decodeURIComponent(url.username);
    const database = decodeURIComponent(url.pathname.slice(1));
    if (url.protocol !== "postgresql:" || !url.hostname || !role || !database || database.includes("/") || url.hash
      || /\p{Cc}/u.test(role + database)) return;
    return { value, url, role, database };
  } catch {
    return;
  }
}

function dedicatedConnection(value: string | undefined) {
  const target = connection(value);
  if (!target) return;
  const { url } = target;
  const parameters = [...url.searchParams.keys()];
  if (!url.password || new Set(parameters).size !== parameters.length
    || parameters.some(parameter => !dedicatedParameters.has(parameter))
    || (url.searchParams.get("schema") ?? "public") !== "public"
    || url.searchParams.get("connection_limit") !== "1"
    || url.searchParams.get("sslmode") !== "require"
    || url.searchParams.get("sslaccept") !== "strict"
    || !url.searchParams.get("sslcert")?.trim()) return;
  return target;
}

function compatibleHost(ordinary: URL, target: URL): boolean {
  if (target.hostname === ordinary.hostname) return true;
  return ["127.0.0.1", "[::1]"].includes(ordinary.hostname) && isIP(target.hostname) === 0 &&
    !target.hostname.startsWith("[");
}

async function verifyLoopbackHosts(hosts: readonly string[]): Promise<void> {
  try {
    for (const host of new Set(hosts)) {
      const addresses = await lookup(host, { all: true, verbatim: true });
      if (!addresses.length || addresses.some(({ address }) => address !== "127.0.0.1" && address !== "::1")) {
        throw new Error();
      }
    }
  } catch {
    throw new Error("归档连接主机核验失败");
  }
}

async function authenticated(client: PrismaClient | undefined, role: string | undefined): Promise<boolean> {
  if (!client || !role) return false;
  try {
    const rows = await client.$queryRaw<Array<{ verified: boolean }>>(Prisma.sql`
      SELECT current_user = ${role} AND session_user = ${role}
        AND COALESCE((SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid = pg_backend_pid()), false) AS verified
    `);
    return rows.length === 1 && rows[0].verified === true;
  } catch {
    return false;
  }
}

@Injectable()
export class ContractDirectArchiveRuntime implements OnApplicationBootstrap, OnApplicationShutdown {
  readonly issuer?: PrismaClient;
  readonly executor?: PrismaClient;
  private issuerRole?: string;
  private executorRole?: string;
  private readonly loopbackHosts: string[] = [];

  constructor() {
    const ordinary = connection(process.env.DATABASE_URL);
    const issuer = dedicatedConnection(process.env.DIRECT_ARCHIVE_ISSUER_DATABASE_URL);
    const executor = dedicatedConnection(process.env.DIRECT_ARCHIVE_RUNTIME_DATABASE_URL);
    if (!ordinary || !issuer || !executor || new Set([ordinary.role, issuer.role, executor.role]).size !== 3
      || [issuer, executor].some(target => target.database !== ordinary.database
        || !compatibleHost(ordinary.url, target.url)
        || (target.url.port || "5432") !== (ordinary.url.port || "5432"))) return;

    // These clients connect lazily when the qualified route invokes each transport.
    this.loopbackHosts.push(...[issuer, executor].filter(target => target.url.hostname !== ordinary.url.hostname).map(target => target.url.hostname));
    this.issuerRole = issuer.role;
    this.executorRole = executor.role;
    this.issuer = new PrismaClient({ datasources: { db: { url: issuer.value } } });
    this.executor = new PrismaClient({ datasources: { db: { url: executor.value } } });
  }

  async authenticationResults(): Promise<{ issuer: boolean; executor: boolean }> {
    const [issuer, executor] = await Promise.all([authenticated(this.issuer, this.issuerRole), authenticated(this.executor, this.executorRole)]);
    return { issuer, executor };
  }

  async verifyAuthentication(): Promise<boolean> {
    const { issuer, executor } = await this.authenticationResults();
    return issuer && executor;
  }

  async onApplicationBootstrap(): Promise<void> {
    await verifyLoopbackHosts(this.loopbackHosts);
    if (process.env.JG_VERIFY_ARCHIVE_AUTH_ON_START === "1" && !(await this.verifyAuthentication())) {
      throw new Error("归档连接核验失败");
    }
  }

  async onApplicationShutdown() {
    await Promise.all([...new Set([this.issuer, this.executor])].map(client => client?.$disconnect()));
  }
}

/** Q2's installed issuer binding requires logins disjoint from all outside logins. */
@Injectable()
export class ContractUpwardDirectArchiveRuntime implements OnApplicationBootstrap, OnApplicationShutdown {
  readonly issuer?: PrismaClient;
  readonly executor?: PrismaClient;
  private issuerRole?: string;
  private executorRole?: string;
  private readonly loopbackHosts: string[] = [];

  constructor() {
    const ordinary = connection(process.env.DATABASE_URL);
    const issuer = dedicatedConnection(process.env.UPWARD_DIRECT_ARCHIVE_ISSUER_DATABASE_URL);
    const executor = dedicatedConnection(process.env.UPWARD_DIRECT_ARCHIVE_RUNTIME_DATABASE_URL);
    const outsideRoles = [connection(process.env.DIRECT_ARCHIVE_ISSUER_DATABASE_URL)?.role,
      connection(process.env.DIRECT_ARCHIVE_RUNTIME_DATABASE_URL)?.role].filter(Boolean);
    if (!ordinary || !issuer || !executor || new Set([ordinary.role, issuer.role, executor.role]).size !== 3
      || [issuer, executor].some(target => outsideRoles.includes(target.role) || target.database !== ordinary.database
        || !compatibleHost(ordinary.url, target.url) || (target.url.port || "5432") !== (ordinary.url.port || "5432"))) return;
    this.loopbackHosts.push(...[issuer, executor].filter(target => target.url.hostname !== ordinary.url.hostname).map(target => target.url.hostname));
    this.issuerRole = issuer.role;
    this.executorRole = executor.role;
    this.issuer = new PrismaClient({ datasources: { db: { url: issuer.value } } });
    this.executor = new PrismaClient({ datasources: { db: { url: executor.value } } });
  }

  async authenticationResults(): Promise<{ issuer: boolean; executor: boolean }> {
    const [issuer, executor] = await Promise.all([authenticated(this.issuer, this.issuerRole), authenticated(this.executor, this.executorRole)]);
    return { issuer, executor };
  }

  async verifyAuthentication(): Promise<boolean> {
    const { issuer, executor } = await this.authenticationResults();
    return issuer && executor;
  }

  async onApplicationBootstrap(): Promise<void> {
    await verifyLoopbackHosts(this.loopbackHosts);
    if (process.env.JG_VERIFY_ARCHIVE_AUTH_ON_START === "1" && !(await this.verifyAuthentication())) {
      throw new Error("归档连接核验失败");
    }
  }

  async onApplicationShutdown() {
    await Promise.all([...new Set([this.issuer, this.executor])].map(client => client?.$disconnect()));
  }
}
