import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { ProjectOwnerContractService } from "./project-owner-contract.service";

describe("ProjectOwnerContractService", () => {
  const SHA = "a".repeat(64);

  function buildHarness() {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "proj-1",
          name: "测试总包项目",
          code: "PRJ-001",
          isActive: true
        })
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "pos-dir" }])
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-dir", key: "contract_director" }])
      },
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "aff-1",
          affiliateNameSnapshot: "中建某局集团有限公司",
          affiliateCreditCodeSnapshot: "91110000100000001X"
        })
      },
      projectOwnerContract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "oc-1",
            projectId: "proj-1",
            ownerName: "厦门市某建设投资有限公司",
            contractName: "一期工程施工总承包合同",
            contractCode: "YZ-2026-001",
            signedAt: new Date("2026-06-01T00:00:00Z"),
            amountNature: "fixed",
            amountCents: 100_000_000n,
            estimatedAmountCents: null,
            taxRateBps: 900,
            pricingMethod: "固定总价",
            paymentTermsSummary: "按月进度80%支付",
            retentionSummary: "3%质保金",
            affiliateAssignmentId: "aff-1",
            affiliateBusinessPartyVersionId: "bpv-1",
            affiliateNameSnapshot: "中建某局集团有限公司",
            affiliateCreditCodeSnapshot: "91110000100000001X",
            fileId: "file-oc-1",
            documentVersion: 1,
            fileContentSha256Snapshot: SHA,
            recordedByUserId: "director-1",
            recordedByRoleKey: "contract_director",
            confirmedByUserId: "director-1",
            confirmedAt: new Date("2026-06-02T00:00:00Z"),
            selfConfirmed: true,
            selfConfirmReason: "主管现场核验签章原件",
            status: "effective",
            returnReason: null,
            returnedByUserId: null,
            returnedAt: null,
            withdrawnByUserId: null,
            withdrawnAt: null,
            withdrawReason: null,
            voidedAt: null,
            voidedByUserId: null,
            voidReason: null,
            createdAt: new Date("2026-06-01T00:00:00Z"),
            updatedAt: new Date("2026-06-02T00:00:00Z")
          }
        ]),
        findFirst: jest.fn(),
        findUniqueOrThrow: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn()
      },
      projectOwnerContractSupplement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "supp-1",
            projectId: "proj-1",
            ownerContractId: "oc-1",
            supplementCode: "YZ-2026-001-B1",
            supplementName: "增加室外管网补充协议",
            signedAt: new Date("2026-08-01T00:00:00Z"),
            changeDirection: "increase",
            amountDeltaCents: 20_000_000n,
            summary: "新增室外管网工程量",
            fileId: "file-supp-1",
            documentVersion: 1,
            fileContentSha256Snapshot: SHA,
            recordedByUserId: "staff-1",
            recordedByRoleKey: "contract_staff",
            status: "effective",
            confirmedByUserId: "director-1",
            confirmedAt: new Date("2026-08-02T00:00:00Z"),
            selfConfirmed: false,
            selfConfirmReason: null,
            returnReason: null,
            returnedByUserId: null,
            returnedAt: null,
            withdrawnByUserId: null,
            withdrawnAt: null,
            withdrawReason: null,
            voidedAt: null,
            voidedByUserId: null,
            voidReason: null,
            createdAt: new Date("2026-08-01T00:00:00Z"),
            updatedAt: new Date("2026-08-02T00:00:00Z")
          }
        ]),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn()
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "director-1", name: "合同主管" },
          { id: "staff-1", name: "合同专员" }
        ])
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-supp-2",
          uploadedByUserId: "director-1",
          storageStatus: "active",
          contentSha256: SHA
        })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (work: (client: typeof tx) => unknown) => work(tx))
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectOwnerContractService(prisma as never, audit as never, auth as never);
    return { service, tx, audit, auth };
  }

  it("lists project owner contracts with effective total including confirmed supplements and director record action", async () => {
    const { service } = buildHarness();
    const res = await service.listByProject("proj-1", "director-1");

    expect(res.availableActions).toEqual(["record_owner_contract"]);
    expect(res.canSelfConfirm).toBe(true);
    expect(res.summary).toMatchObject({
      totalCount: 1,
      effectiveCount: 1,
      effectiveFixedTotalCents: "120000000"
    });
    expect(res.contracts[0]).toMatchObject({
      contractCode: "YZ-2026-001",
      effectiveAmountCents: "120000000",
      supplementDeltaCents: "20000000",
      selfConfirmed: true
    });
  });

  it("requires selfConfirmReason when contract_director self-confirms their own supplement and logs 主管自录自认", async () => {
    const { service, tx, audit } = buildHarness();
    tx.projectOwnerContract.findFirst.mockResolvedValue({
      id: "oc-1",
      amountNature: "fixed",
      amountCents: 100_000_000n,
      estimatedAmountCents: null
    });
    tx.projectOwnerContractSupplement.findFirst.mockResolvedValue({
      id: "supp-self",
      projectId: "proj-1",
      ownerContractId: "oc-1",
      changeDirection: "increase",
      amountDeltaCents: 5_000_000n,
      recordedByUserId: "director-1",
      status: "pending_confirm"
    });
    tx.projectOwnerContractSupplement.update.mockResolvedValue({
      id: "supp-self",
      projectId: "proj-1",
      ownerContractId: "oc-1",
      supplementCode: "YZ-B2",
      supplementName: "增项协议",
      signedAt: new Date("2026-09-01T00:00:00Z"),
      changeDirection: "increase",
      amountDeltaCents: 5_000_000n,
      summary: "新增项",
      fileId: "file-supp-2",
      documentVersion: 1,
      fileContentSha256Snapshot: SHA,
      recordedByUserId: "director-1",
      recordedByRoleKey: "contract_director",
      status: "effective",
      confirmedByUserId: "director-1",
      confirmedAt: new Date(),
      selfConfirmed: true,
      selfConfirmReason: "主管原件核对无误",
      returnReason: null,
      returnedAt: null,
      withdrawReason: null,
      withdrawnAt: null,
      voidReason: null,
      voidedAt: null,
      createdAt: new Date(),
      updatedAt: new Date()
    });

    await expect(
      service.confirmSupplement("proj-1", "oc-1", "supp-self", "director-1", {
        confirmationPassword: "pw"
      })
    ).rejects.toThrow(BadRequestException);

    const confirmed = await service.confirmSupplement("proj-1", "oc-1", "supp-self", "director-1", {
      confirmationPassword: "pw",
      selfConfirmReason: "主管原件核对无误"
    });
    expect(confirmed.selfConfirmed).toBe(true);
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "project.owner_contract_supplement.confirm",
        metadata: expect.objectContaining({
          selfConfirmed: true,
          auditTag: "主管自录自认"
        })
      })
    );
  });

  it("blocks another user from withdrawing someone else's pending owner contract", async () => {
    const { service, tx } = buildHarness();
    tx.projectOwnerContract.findFirst.mockResolvedValue({
      id: "oc-pending",
      projectId: "proj-1",
      recordedByUserId: "staff-1",
      status: "pending_confirm"
    });

    await expect(
      service.withdrawOwnerContract("proj-1", "oc-pending", "director-1", {})
    ).rejects.toThrow(ForbiddenException);
  });

  it("filters out non-effective owner contracts and masks amounts, terms, and fileIds for project employees (P1-4)", async () => {
    const { service, tx } = buildHarness();
    tx.userPosition.findMany.mockResolvedValue([]);
    tx.projectMember.findMany.mockResolvedValue([{ positionKey: "employee" }]);
    tx.position.findMany.mockResolvedValue([]);
    const effectiveContract = (await tx.projectOwnerContract.findMany())[0];
    const pendingContract = {
      ...effectiveContract,
      id: "oc-pending",
      contractCode: "YZ-2026-002",
      status: "pending_confirm"
    };
    const effectiveSupp = (await tx.projectOwnerContractSupplement.findMany())[0];
    const pendingSupp = {
      ...effectiveSupp,
      id: "supp-pending",
      status: "pending_confirm"
    };
    tx.projectOwnerContract.findMany.mockResolvedValue([effectiveContract, pendingContract]);
    tx.projectOwnerContractSupplement.findMany.mockResolvedValue([effectiveSupp, pendingSupp]);

    const res = await service.listByProject("proj-1", "emp-1");
    expect(res.contracts).toHaveLength(1);
    expect(res.contracts[0]).toMatchObject({
      id: "oc-1",
      contractCode: "YZ-2026-001",
      amountCents: null,
      estimatedAmountCents: null,
      supplementDeltaCents: null,
      effectiveAmountCents: null,
      taxRateBps: null,
      paymentTermsSummary: null,
      retentionSummary: null,
      fileId: null,
      fileContentSha256Snapshot: null,
      availableActions: []
    });
    expect(res.contracts[0].supplements).toHaveLength(1);
    expect(res.contracts[0].supplements[0]).toMatchObject({
      id: "supp-1",
      amountDeltaCents: null,
      fileId: null,
      fileContentSha256Snapshot: null,
      availableActions: []
    });
    expect(res.summary).toEqual({
      totalCount: 1,
      effectiveCount: 1,
      pendingConfirmCount: 0,
      effectiveFixedTotalCents: null,
      hasUncappedEffective: false
    });

    tx.projectOwnerContract.findFirst.mockResolvedValueOnce(pendingContract);
    await expect(service.getDetail("proj-1", "oc-pending", "emp-1")).rejects.toThrow(
      ForbiddenException
    );

    tx.projectOwnerContract.findFirst.mockResolvedValueOnce(effectiveContract);
    const detail = await service.getDetail("proj-1", "oc-1", "emp-1");
    expect(detail.contract.amountCents).toBeNull();
    expect(detail.contract.fileId).toBeNull();
  });

  it("blocks global-only employees without project membership from reading project owner contracts (P1-4)", async () => {
    const { service, tx } = buildHarness();
    tx.userPosition.findMany.mockImplementation(({ where }: { where: { projectId: string | null } }) =>
      Promise.resolve(where.projectId === null ? [{ positionId: "pos-emp" }] : [])
    );
    tx.projectMember.findMany.mockResolvedValue([]);
    tx.position.findMany.mockResolvedValue([{ id: "pos-emp", key: "employee" }]);

    await expect(service.listByProject("proj-1", "outsider-emp")).rejects.toThrow(
      ForbiddenException
    );
  });
});
