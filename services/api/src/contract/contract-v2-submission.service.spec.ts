import { ContractV2SubmissionService } from "./contract-v2-submission.service";
import { contractParallelDutyIdentity } from "./contract-parallel-duty-access";

jest.mock("./contract-parallel-duty-access", () => ({
  ...jest.requireActual("./contract-parallel-duty-access"),
  contractParallelDutyIdentity: jest.fn()
}));

describe("ContractV2SubmissionService return_to_previous node cleanup (P2-9)", () => {
  it("clears approvedRoleKeys on both targetNodeIndex - 1 and targetNodeIndex on serial return_to_previous", async () => {
    const fingerprint = "a".repeat(64);
    const updatedAt = new Date("2026-12-20T08:00:00.000Z");
    const version = {
      id: "cv-1",
      contractId: "c-1",
      numericProtocolVersion: 2,
      signingSubjectType: "our_company",
      status: "in_approval",
      documentContentRevision: 1,
      documentContentFingerprint: fingerprint,
      updatedAt
    };
    const round = {
      id: "round-1",
      businessType: "contract_version",
      businessId: version.id,
      flowType: "contract.approve",
      status: "in_progress",
      applicantUserId: "u-staff",
      currentNodeIndex: 1,
      updatedAt,
      frozenNodes: [
        {
          name: "项目经理",
          mode: "any",
          roleKeys: ["project_manager"],
          approvedRoleKeys: ["project_manager"],
          executionMode: "serial",
          protocolVersion: 1,
          submissionSnapshot: {
            submissionProtocolVersion: 2,
            contractVersionId: version.id,
            documentContentRevision: 1,
            documentContentFingerprint: fingerprint
          }
        },
        {
          name: "合同部会签",
          mode: "all",
          roleKeys: ["contract_director", "finance_director"],
          approvedRoleKeys: ["contract_director"],
          executionMode: "serial",
          protocolVersion: 1
        }
      ]
    };

    jest.mocked(contractParallelDutyIdentity).mockResolvedValue({
      approvedRoleKey: "finance_director",
      representedUserId: "u-fin",
      viaAssignment: false,
      delegationId: null
    });

    let persistedNodes: Array<{ approvedRoleKeys?: string[] }> = [];
    const tx = {
      $queryRaw: jest.fn(async (query: { strings?: string[] }) => {
        const sql = query?.strings?.join(" ") ?? "";
        if (sql.includes("AuditLog") || sql.includes("actorUserId")) {
          return [{ actorUserId: "u-staff" }];
        }
        return [];
      }),
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue(version),
        update: jest.fn().mockResolvedValue(version)
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-1",
          projectId: "proj-1",
          code: "HT-2026-001",
          voidedAt: null
        })
      },
      approvalInstance: {
        findUnique: jest.fn().mockResolvedValue(round),
        findMany: jest.fn().mockResolvedValue([round]),
        update: jest.fn(async ({ data }: { data: { frozenNodes: Array<{ approvedRoleKeys?: string[] }> } }) => {
          persistedNodes = data.frozenNodes;
          return { ...round, ...data };
        })
      },
      approvalActionLog: {
        create: jest.fn().mockResolvedValue({ id: "act-1" })
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "u-fin", name: "财务主管" })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx))
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };

    const service = new ContractV2SubmissionService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      audit as never,
      auth as never
    );

    const res = await service.reviewIfV2("cv-1", "u-fin", {
      decision: "return_to_previous",
      comment: "请项目经理补充说明",
      expectedApprovalInstanceId: "round-1",
      expectedNodeIndex: 1,
      expectedContractUpdatedAt: updatedAt.toISOString(),
      expectedApprovalUpdatedAt: updatedAt.toISOString()
    });

    expect(res).toMatchObject({ status: "in_approval" });
    expect(persistedNodes).toHaveLength(2);
    expect(persistedNodes[0]!.approvedRoleKeys).toEqual([]);
    expect(persistedNodes[1]!.approvedRoleKeys).toEqual([]);
  });
});
