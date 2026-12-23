import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import type { RoleKey } from "@jiangkong/shared-domain";
import { FundExecutionService } from "./fund-execution.service";

function approvalFixture(options?: { serial?: boolean }) {
  const nodes = options?.serial
    ? [
        { name: "财务主管", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [] as RoleKey[] },
        { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"], approvedRoleKeys: [] as RoleKey[] }
      ]
    : [
        { name: "财务主管", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [] as RoleKey[] },
        { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"], approvedRoleKeys: [] as RoleKey[] },
        { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"], approvedRoleKeys: [] as RoleKey[] }
      ].map((node) => ({ ...node, protocolVersion: 1, executionMode: "parallel" }));
  const approval = {
    id: "fund-approval",
    status: "in_progress",
    currentNodeIndex: 0,
    frozenNodes: nodes,
    applicantUserId: "applicant",
    flowType: "fund_execution_case.approve",
    businessType: "fund_execution_case",
    businessId: "fund-case"
  };
  const submitted = {
    id: "submitted-revision",
    caseKey: "fund-case",
    fundExecutionId: "execution",
    revision: 1,
    status: "submitted",
    executionKind: "bank_transaction",
    direction: "inflow",
    approvalInstanceId: approval.id,
    createdByUserId: "applicant",
    submittedByUserId: "applicant"
  };
  const roleByUser: Record<string, RoleKey> = {
    executive: "chairman",
    gm: "general_manager",
    deputy: "deputy_general_manager",
    finance: "finance_director"
  };
  const digest = "a".repeat(64);
  const database = {
    $queryRaw: async ({ strings, values }: { strings: readonly string[]; values: unknown[] }) => {
      const sql = strings.join("");
      if (sql.includes('FROM "FundExecutionCase"')) return [submitted];
      if (sql.includes('FROM "ApprovalInstance"')) return [approval];
      if (sql.includes('FROM "UserPosition"')) {
        const key = roleByUser[String(values[0])];
        return key ? [{ key }] : [];
      }
      if (sql.includes('FROM "User"')) return [{ id: values[0], name: values[0], isActive: true }];
      if (sql.includes('FROM "HandwrittenSignatureVersion"')) {
        return [{ id: "signature-version", fileId: "signature-file", contentSha256: digest }];
      }
      if (sql.includes('FROM "FileObject"')) {
        return [{ id: "signature-file", contentSha256: digest, storageStatus: "active" }];
      }
      return [];
    },
    approvalDelegation: { findMany: async () => [] },
    approvalActionLog: { create: jest.fn(async () => ({})) },
    approvalInstance: {
      update: jest.fn(async ({ data }: { data: Partial<typeof approval> }) => Object.assign(approval, data))
    }
  };
  const prisma = { $transaction: <T>(work: (tx: typeof database) => Promise<T>) => work(database) };
  const service = new FundExecutionService(prisma as never, {} as never, {} as never, {} as never);
  return { service, database, approval };
}

const approve = { caseId: "fund-case", action: "approve" } as const;

describe("fund execution 3-way parallel approval (finance_director + deputy_general_manager + chairman/general_manager)", () => {
  it("requires all three independent duties; deputy_general_manager is separate from chairman/general_manager", async () => {
    const { service, database, approval } = approvalFixture();

    await expect(service.reviewApproval("viewer", approve)).rejects.toBeInstanceOf(ForbiddenException);

    // 1. Chairman signs first (step 3) -> still in_progress, cursor stays at 0 (finance_director)
    await expect(service.reviewApproval("executive", approve)).resolves.toMatchObject({ status: "in_progress" });
    expect(approval).toMatchObject({
      currentNodeIndex: 0,
      frozenNodes: [
        { approvedRoleKeys: [] },
        { approvedRoleKeys: [] },
        { approvedRoleKeys: ["chairman"] }
      ]
    });
    // General manager cannot double-sign the already-satisfied chairman/GM OR-sign slot
    await expect(service.reviewApproval("gm", approve)).rejects.toBeInstanceOf(ForbiddenException);

    // 2. Finance director signs second (step 1) -> still in_progress, cursor advances to 1 (deputy_general_manager)
    await expect(service.reviewApproval("finance", approve)).resolves.toMatchObject({ status: "in_progress" });
    expect(approval).toMatchObject({
      currentNodeIndex: 1,
      frozenNodes: [
        { approvedRoleKeys: ["finance_director"] },
        { approvedRoleKeys: [] },
        { approvedRoleKeys: ["chairman"] }
      ]
    });
    await expect(service.reviewApproval("finance", approve)).rejects.toBeInstanceOf(ForbiddenException);

    // 3. Deputy general manager signs third (step 2) -> approved, cursor advances to 3
    await expect(service.reviewApproval("deputy", approve)).resolves.toMatchObject({ status: "approved" });
    expect(approval).toMatchObject({
      currentNodeIndex: 3,
      frozenNodes: [
        { approvedRoleKeys: ["finance_director"] },
        { approvedRoleKeys: ["deputy_general_manager"] },
        { approvedRoleKeys: ["chairman"] }
      ]
    });
    await expect(service.reviewApproval("deputy", approve)).rejects.toBeInstanceOf(ConflictException);

    expect(database.approvalActionLog.create).toHaveBeenCalledTimes(3);
    expect(database.approvalActionLog.create).toHaveBeenNthCalledWith(1, expect.objectContaining({
      data: expect.objectContaining({ approvedRoleKey: "chairman", metadata: expect.objectContaining({ fundExecutionApprovalStep: 3 }) })
    }));
    expect(database.approvalActionLog.create).toHaveBeenNthCalledWith(2, expect.objectContaining({
      data: expect.objectContaining({ approvedRoleKey: "finance_director", metadata: expect.objectContaining({ fundExecutionApprovalStep: 1 }) })
    }));
    expect(database.approvalActionLog.create).toHaveBeenNthCalledWith(3, expect.objectContaining({
      data: expect.objectContaining({ approvedRoleKey: "deputy_general_manager", metadata: expect.objectContaining({ fundExecutionApprovalStep: 2 }) })
    }));
  });

  it("allows deputy_general_manager to return an unsigned parallel round with step 2", async () => {
    const { service, database, approval } = approvalFixture();
    await expect(
      service.reviewApproval("deputy", { caseId: "fund-case", action: "return_to_applicant", comment: "请补充银行回单说明" })
    ).resolves.toMatchObject({ status: "returned_to_applicant" });
    expect(approval.status).toBe("returned_to_applicant");
    expect(database.approvalActionLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        action: "return_to_applicant",
        approvedRoleKey: "deputy_general_manager",
        metadata: expect.objectContaining({ fundExecutionApprovalStep: 2 }),
        comment: "请补充银行回单说明"
      })
    }));
  });

  it("preserves legacy 2-node serial approval behavior for historical instances", async () => {
    const { service, approval } = approvalFixture({ serial: true });
    await expect(service.reviewApproval("executive", approve)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.reviewApproval("deputy", approve)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.reviewApproval("finance", approve)).resolves.toMatchObject({ status: "in_progress" });
    expect(approval.currentNodeIndex).toBe(1);
    await expect(service.reviewApproval("executive", approve)).resolves.toMatchObject({ status: "approved" });
    expect(approval.currentNodeIndex).toBe(1);
  });

  it("supports return_to_previous on canonical 2-node serial rounds and rejects it on node 0 or parallel rounds", async () => {
    const parallel = approvalFixture();
    await expect(
      parallel.service.reviewApproval("deputy", { caseId: "fund-case", action: "return_to_previous", comment: "退回上一节点" })
    ).rejects.toBeInstanceOf(BadRequestException);

    const { service, database, approval } = approvalFixture({ serial: true });
    await expect(
      service.reviewApproval("finance", { caseId: "fund-case", action: "return_to_previous", comment: "首节点不可退回" })
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(service.reviewApproval("finance", approve)).resolves.toMatchObject({ status: "in_progress" });
    expect(approval.currentNodeIndex).toBe(1);

    await expect(
      service.reviewApproval("executive", { caseId: "fund-case", action: "return_to_previous", comment: "请财务主管复核流水归属" })
    ).resolves.toMatchObject({ status: "in_progress" });
    expect(approval.status).toBe("in_progress");
    expect(approval.currentNodeIndex).toBe(0);
    expect(database.approvalActionLog.create).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        action: "return_to_previous",
        approvedRoleKey: "chairman",
        comment: "请财务主管复核流水归属"
      })
    }));
  });

  it("locks migration #359 SQL to 3 parallel duties with deputy_general_manager independent from chairman/general_manager", () => {
    const sql = readFileSync(
      path.resolve(__dirname, "../../prisma/migrations/20261207100000_fund_execution_default_parallel/migration.sql"),
      "utf8"
    );
    expect(sql).toContain("IF jsonb_array_length(nodes) <> 3");
    expect(sql).toContain('"roleKeys":["deputy_general_manager"]');
    expect(sql).toContain('"roleKeys":["chairman","general_manager"]');
    expect(sql).toContain("WHEN event_role = 'deputy_general_manager' THEN '2'");
    expect(sql).toContain("WHEN event_role IN ('chairman', 'general_manager') THEN '3'");
    expect(sql).toContain("cursor_index IS DISTINCT FROM 3");
  });
});
