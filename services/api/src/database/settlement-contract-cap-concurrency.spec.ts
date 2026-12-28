import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import {
  assertContractSettlementCapacity,
  SettlementContractCapacityDenial,
  type ContractSettlementCapacityFacts
} from "../settlement/contract-settlement-capacity";

describe("settlement contract cap database concurrency", () => {
  const integrationTest = process.env.RUN_SETTLEMENT_CONTRACT_CAP_CONCURRENCY === "1"
    ? it
    : it.skip;

  integrationTest("serializes on Contract so two individually valid submissions cannot exceed the cap", async () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl || process.env.NODE_ENV === "production") {
      throw new Error("结算合同上限并发测试必须连接非生产隔离数据库");
    }
    const schema = `settlement_cap_${randomUUID().replace(/-/g, "")}`;
    const admin = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    const isolatedUrl = new URL(databaseUrl);
    isolatedUrl.searchParams.set("schema", schema);
    const clients = [0, 1].map(() => new PrismaClient({
      datasources: { db: { url: isolatedUrl.toString() } }
    }));
    let schemaCreated = false;

    try {
      await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      schemaCreated = true;
      await clients[0]!.$executeRawUnsafe(`CREATE TABLE "Contract" (
        "id" TEXT PRIMARY KEY, "projectId" TEXT NOT NULL, "contractTypeKey" TEXT
      )`);
      await clients[0]!.$executeRawUnsafe(`CREATE TABLE "Settlement" (
        "id" TEXT PRIMARY KEY, "contractId" TEXT NOT NULL, "projectId" TEXT NOT NULL,
        "status" TEXT NOT NULL, "amountCents" BIGINT NOT NULL
      )`);
      await clients[0]!.$executeRawUnsafe(`CREATE TABLE "AuditLog" (
        "id" TEXT PRIMARY KEY, "actorUserId" TEXT NOT NULL, "action" TEXT NOT NULL,
        "businessType" TEXT NOT NULL, "businessId" TEXT NOT NULL, "metadata" JSONB NOT NULL
      )`);
      await clients[0]!.$executeRaw`INSERT INTO "Contract" VALUES ('contract-1','project-1','material_purchase')`;

      const capacityFacts: ContractSettlementCapacityFacts = {
        contractId: "contract-1",
        contractVersionId: "version-1",
        contractAmountCents: 1_000n,
        historicalPositiveIncreaseCents: 0n,
        pricingNature: "fixed_total",
        amountLimitType: "capped"
      };

      const submitUnderContractLock = async (
        client: PrismaClient,
        requestedAmountCents: bigint,
        actorUserId?: string
      ) => {
        try {
          return await client.$transaction(async (tx) => {
            await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Contract" WHERE "id" = 'contract-1' FOR UPDATE`);
            const [{ total }] = await tx.$queryRaw<Array<{ total: bigint }>>(Prisma.sql`
              SELECT COALESCE(SUM("amountCents"), 0)::bigint AS total
              FROM "Settlement"
              WHERE "contractId" = 'contract-1' AND "status" NOT IN ('rejected', 'withdrawn', 'voided')
            `);
            assertContractSettlementCapacity(capacityFacts, total, requestedAmountCents);
            const id = randomUUID();
            await tx.$executeRaw(Prisma.sql`
              INSERT INTO "Settlement" ("id", "contractId", "projectId", "status", "amountCents")
              VALUES (${id}, 'contract-1', 'project-1', 'effective', ${requestedAmountCents})
            `);
            return { id, amountCents: requestedAmountCents };
          });
        } catch (error) {
          if (actorUserId && error instanceof SettlementContractCapacityDenial) {
            await client.$executeRaw(Prisma.sql`
              INSERT INTO "AuditLog" ("id", "actorUserId", "action", "businessType", "businessId", "metadata")
              VALUES (
                ${randomUUID()},
                ${actorUserId},
                'settlement.contract_capacity.denied',
                'contract',
                ${capacityFacts.contractId},
                ${JSON.stringify({
                  occupiedAmountCents: error.facts.occupiedAmountCents.toString(),
                  requestedAmountCents: error.facts.requestedAmountCents.toString()
                })}::jsonb
              )
            `);
          }
          throw error;
        }
      };

      const results = await Promise.allSettled(
        clients.map((client) => submitUnderContractLock(client, 600n))
      );
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
      expect(await clients[0]!.$queryRaw<Array<{ total: bigint; count: bigint }>>`
        SELECT COALESCE(SUM("amountCents"),0)::bigint AS total, COUNT(*)::bigint AS count FROM "Settlement"
      `).toEqual([{ total: 600n, count: 1n }]);

      await expect(submitUnderContractLock(clients[0]!, 401n, "staff-1")).rejects.toThrow(
        "请先完成合同变更"
      );

      expect(await clients[0]!.$queryRaw<Array<{ count: bigint }>>`
        SELECT COUNT(*)::bigint AS count FROM "Settlement"
      `).toEqual([{ count: 1n }]);
      expect(await clients[0]!.$queryRaw<Array<{ count: bigint }>>`
        SELECT COUNT(*)::bigint AS count FROM "AuditLog"
        WHERE "action" = 'settlement.contract_capacity.denied'
      `).toEqual([{ count: 1n }]);
    } finally {
      await Promise.allSettled(clients.map((client) => client.$disconnect()));
      if (schemaCreated) {
        await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      }
      await admin.$disconnect();
    }
  }, 20_000);
});
