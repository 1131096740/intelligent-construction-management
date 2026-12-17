import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { FundAccountCashReturnService } from "./fund-account-cash-return.service";

function makeService(
  roles: string[],
  options?: {
    custodianId?: string | null;
    asOfDate?: string;
    balanceYuan?: string | null;
    passwordOk?: boolean;
  }
) {
  const custodianId = options?.custodianId === undefined ? "actor-1" : options.custodianId;
  const asOfDate = options?.asOfDate ?? "2026-11-01";
  const balanceYuan = options?.balanceYuan === undefined ? "10000.0000" : options.balanceYuan;
  const tx = {
    user: { findUnique: jest.fn().mockResolvedValue({ id: "actor-1", isActive: true }) },
    userPosition: {
      findMany: jest.fn().mockResolvedValue(
        roles.map((key, index) => ({ positionId: `pos-${index}`, projectId: null, position: { key } }))
      )
    },
    position: {
      findMany: jest.fn().mockResolvedValue(
        roles.map((key, index) => ({ id: `pos-${index}`, key }))
      )
    },
    registeredFundAccount: {
      findUnique: jest.fn().mockResolvedValue({
        id: "acc-cash",
        scopeKey: "public_cash",
        kind: "public_cash",
        publicCashCustody: custodianId ? { currentCustodianId: custodianId } : null,
        registrations: [
          {
            id: "reg-1",
            accountId: "acc-cash",
            version: 1,
            status: "confirmed",
            asOfDate,
            balanceYuan: balanceYuan === null ? null : { toFixed: () => balanceYuan },
            coveredExecutionIds: [],
            sources: []
          }
        ]
      })
    },
    projectCashReturnRegistration: {
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([])
    },
    project: {
      findFirst: jest.fn().mockResolvedValue({ id: "proj-1", code: "PRJ-1", name: "测试项目" })
    },
    contract: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null)
    },
    contractVersion: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null)
    },
    projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
    projectParticipatingCompany: { findMany: jest.fn().mockResolvedValue([]) },
    companyEntity: { findMany: jest.fn().mockResolvedValue([]) },
    settlement: { findMany: jest.fn().mockResolvedValue([]) },
    signedContractSettlement: { findMany: jest.fn().mockResolvedValue([]) },
    contractTakeover: { findMany: jest.fn().mockResolvedValue([]) },
    fundAccountBalanceRegistration: {
      findFirst: jest.fn().mockResolvedValue({
        id: "reg-1",
        accountId: "acc-cash",
        version: 1,
        status: "confirmed",
        asOfDate,
        balanceYuan: balanceYuan === null ? null : { toFixed: () => balanceYuan },
        coveredExecutionIds: [],
        sources: []
      }),
      findMany: jest.fn().mockResolvedValue([{ id: "reg-1" }]),
      count: jest.fn().mockResolvedValue(0)
    },
    fundAccountSourceBatch: { findMany: jest.fn().mockResolvedValue([]) },
    registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) },
    registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) },
    registeredPrincipalReturnSource: { findMany: jest.fn().mockResolvedValue([]) },
    registeredPaymentFunding: { findMany: jest.fn().mockResolvedValue([]) }
  };
  const prisma = {
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx))
  };
  const audit = { record: jest.fn() };
  const auth = {
    confirmPassword: jest.fn().mockImplementation(async () => {
      if (options?.passwordOk === false) {
        throw new ForbiddenException("密码核验失败");
      }
    })
  };
  const reviewNotifications = {
    queuePendingReview: jest.fn().mockResolvedValue(true),
    queueReturned: jest.fn().mockResolvedValue(true),
    afterCommit: jest.fn().mockResolvedValue(undefined)
  };
  return {
    service: new FundAccountCashReturnService(
      prisma as never,
      audit as never,
      auth as never,
      undefined,
      reviewNotifications as never
    ),
    auth,
    tx,
    reviewNotifications
  };
}

describe("FundAccountCashReturnService validation & authorization", () => {
  it("rejects unbalanced gross != net + fee before opening any transaction", async () => {
    const { service } = makeService(["comprehensive_director"]);
    await expect(
      service.register("actor-1", {
        expectedRegistrationId: "reg-1",
        idempotencyKey: "key-1",
        projectId: "proj-1",
        sourceKind: "inside_contract",
        grossReturnedAmountYuan: "400000",
        netCashReceivedYuan: "390000",
        handlingFeeYuan: "8000",
        receivedOn: "2026-11-10",
        reduceOriginalCost: true,
        evidenceReference: "现金清点签收单"
      })
    ).rejects.toThrow(BadRequestException);
  });

  it("rejects outside_contract when linkedCompanyEntityId is supplied or both contract links are supplied", async () => {
    const { service } = makeService(["comprehensive_director"]);
    await expect(
      service.register("actor-1", {
        expectedRegistrationId: "reg-1",
        idempotencyKey: "key-2",
        projectId: "proj-1",
        sourceKind: "outside_contract",
        linkedCompanyEntityId: "co-1",
        grossReturnedAmountYuan: "100000",
        netCashReceivedYuan: "98000",
        handlingFeeYuan: "2000",
        receivedOn: "2026-11-10",
        reduceOriginalCost: true,
        evidenceReference: "现金签收"
      })
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.register("actor-1", {
        expectedRegistrationId: "reg-1",
        idempotencyKey: "key-2b",
        projectId: "proj-1",
        sourceKind: "outside_contract",
        contractId: "c-1",
        affiliateContractFactId: "f-1",
        grossReturnedAmountYuan: "100000",
        netCashReceivedYuan: "98000",
        handlingFeeYuan: "2000",
        receivedOn: "2026-11-10",
        reduceOriginalCost: true,
        evidenceReference: "现金签收"
      })
    ).rejects.toThrow(BadRequestException);
  });

  it("forbids finance_staff and non-custodian comprehensive_director from registering post_opening_add cash return", async () => {
    const { service: staffSvc } = makeService(["finance_staff"], { custodianId: "other-custodian" });
    await expect(
      staffSvc.register("actor-1", {
        expectedRegistrationId: "reg-1",
        openingTreatment: "post_opening_add",
        idempotencyKey: "key-3",
        projectId: "proj-1",
        sourceKind: "other",
        grossReturnedAmountYuan: "10000",
        netCashReceivedYuan: "10000",
        handlingFeeYuan: "0",
        receivedOn: "2026-11-10",
        reduceOriginalCost: false,
        evidenceReference: "现金签收单"
      })
    ).rejects.toThrow(ForbiddenException);

    const { service: nonCustodianDualSvc } = makeService(["comprehensive_director", "finance_director"], {
      custodianId: "other-custodian"
    });
    await expect(
      nonCustodianDualSvc.register("actor-1", {
        expectedRegistrationId: "reg-1",
        openingTreatment: "post_opening_add",
        idempotencyKey: "key-3b",
        projectId: "proj-1",
        sourceKind: "other",
        grossReturnedAmountYuan: "10000",
        netCashReceivedYuan: "10000",
        handlingFeeYuan: "0",
        receivedOn: "2026-11-10",
        reduceOriginalCost: false,
        evidenceReference: "现金签收单"
      })
    ).rejects.toThrow(ForbiddenException);
  });

  it("enforces three-state opening date policy and password confirmation for direct-confirm historical cash return", async () => {
    const { service: custodianSvc } = makeService(["comprehensive_director"], {
      custodianId: "actor-1",
      asOfDate: "2026-12-07"
    });

    // post_opening_add with receivedOn < asOfDate MUST be rejected
    await expect(
      custodianSvc.register("actor-1", {
        expectedRegistrationId: "reg-1",
        openingTreatment: "post_opening_add",
        idempotencyKey: "key-4a",
        projectId: "proj-1",
        sourceKind: "other",
        grossReturnedAmountYuan: "10000",
        netCashReceivedYuan: "10000",
        handlingFeeYuan: "0",
        receivedOn: "2026-12-06",
        reduceOriginalCost: false,
        evidenceReference: "历史回流"
      })
    ).rejects.toThrow(BadRequestException);

    // included_in_opening with receivedOn > asOfDate MUST be rejected
    await expect(
      custodianSvc.register("actor-1", {
        openingTreatment: "included_in_opening",
        idempotencyKey: "key-4b",
        projectId: "proj-1",
        sourceKind: "other",
        grossReturnedAmountYuan: "10000",
        netCashReceivedYuan: "10000",
        handlingFeeYuan: "0",
        receivedOn: "2026-12-08",
        reduceOriginalCost: false,
        evidenceReference: "核对后日期错选历史",
        confirmationPassword: "secret"
      })
    ).rejects.toThrow(BadRequestException);

    // included_in_opening direct confirm without confirmationPassword MUST be rejected
    await expect(
      custodianSvc.register("actor-1", {
        openingTreatment: "included_in_opening",
        idempotencyKey: "key-4c",
        projectId: "proj-1",
        sourceKind: "other",
        grossReturnedAmountYuan: "10000",
        netCashReceivedYuan: "10000",
        handlingFeeYuan: "0",
        receivedOn: "2026-12-05",
        reduceOriginalCost: false,
        evidenceReference: "12月5日历史回流"
      })
    ).rejects.toThrow(BadRequestException);
  });

  it("forbids finance_staff from reversing and requires confirmationPassword on reversal", async () => {
    const { service: staffSvc } = makeService(["finance_staff"], { custodianId: "other-custodian" });
    await expect(
      staffSvc.reverse("actor-1", "cr-1", {
        expectedRegistrationId: "reg-1",
        idempotencyKey: "rev-1",
        reason: "录错金额",
        confirmationPassword: "secret"
      })
    ).rejects.toThrow(ForbiddenException);

    const { service: directorSvc } = makeService(["finance_director"], { custodianId: "other-custodian" });
    await expect(
      directorSvc.reverse("actor-1", "cr-1", {
        expectedRegistrationId: "reg-1",
        idempotencyKey: "rev-2",
        reason: "录错金额",
        confirmationPassword: "   "
      })
    ).rejects.toThrow(BadRequestException);
  });

  it("excludes Option A historical upward contracts and bridged change-supplement carriers from options and register", async () => {
    const { service, tx } = makeService(["comprehensive_director"], {
      custodianId: "actor-1",
      asOfDate: "2026-12-07"
    });
    const contracts = [
      {
        id: "c-inside-valid",
        code: "HT-IN-1",
        temporaryCode: null,
        name: "正常表内下游合同",
        counterparty: "供应商甲",
        contractTypeKey: "subcontract",
        companyEntityId: null,
        companyEntityName: null
      },
      {
        id: "c-upward-option-a",
        code: "HT-UP-1",
        temporaryCode: null,
        name: "历史接管对上总包合同",
        counterparty: "施工企业乙",
        contractTypeKey: "main_contract",
        companyEntityId: "co-a",
        companyEntityName: "我方A公司"
      },
      {
        id: "c-bridged-inside",
        code: "HT-SUP-IN",
        temporaryCode: null,
        name: "已桥接补充协议载体(表内)",
        counterparty: "供应商甲",
        contractTypeKey: "change_supplement",
        companyEntityId: "co-a",
        companyEntityName: "我方A公司"
      },
      {
        id: "c-aff-valid",
        code: "HT-AFF-1",
        temporaryCode: null,
        name: "正常表外下游合同",
        counterparty: "外部劳务队",
        contractTypeKey: "labor",
        companyEntityId: null,
        companyEntityName: null
      },
      {
        id: "c-bridged-aff",
        code: "HT-SUP-AFF",
        temporaryCode: null,
        name: "已桥接补充协议载体(表外)",
        counterparty: "外部劳务队",
        contractTypeKey: "change_supplement",
        companyEntityId: null,
        companyEntityName: null
      }
    ];
    const versions = [
      {
        contractId: "c-inside-valid",
        versionNo: 1,
        status: "effective",
        signingSubjectType: "our_company",
        settlementMode: "settlement_required",
        draftData: { historicalTakeover: true, relationship: "downstream" },
        companyEntityIdSnapshot: "co-a",
        companyEntityNameSnapshot: "我方A公司",
        affiliateNameSnapshot: null
      },
      {
        contractId: "c-upward-option-a",
        versionNo: 1,
        status: "effective",
        signingSubjectType: "our_company",
        settlementMode: "settlement_required",
        draftData: { historicalTakeover: true, relationship: "upward" },
        companyEntityIdSnapshot: "co-a",
        companyEntityNameSnapshot: "我方A公司",
        affiliateNameSnapshot: null
      },
      {
        contractId: "c-bridged-inside",
        versionNo: 1,
        status: "effective",
        signingSubjectType: "our_company",
        settlementMode: "settlement_required",
        draftData: {
          simpleOriginalContractConvergence: {
            signedChangeId: "sc-1",
            originalContractId: "c-inside-valid"
          }
        },
        companyEntityIdSnapshot: "co-a",
        companyEntityNameSnapshot: "我方A公司",
        affiliateNameSnapshot: null
      },
      {
        contractId: "c-aff-valid",
        versionNo: 1,
        status: "effective",
        signingSubjectType: "affiliate",
        settlementMode: "settlement_required",
        draftData: null,
        companyEntityIdSnapshot: null,
        companyEntityNameSnapshot: null,
        affiliateNameSnapshot: "某建工集团"
      },
      {
        contractId: "c-bridged-aff",
        versionNo: 1,
        status: "effective",
        signingSubjectType: "affiliate",
        settlementMode: "settlement_required",
        draftData: {
          simpleOriginalContractConvergence: {
            signedChangeId: "sc-2",
            originalContractId: "c-aff-valid"
          }
        },
        companyEntityIdSnapshot: null,
        companyEntityNameSnapshot: null,
        affiliateNameSnapshot: "某建工集团"
      }
    ];
    tx.contract.findMany.mockResolvedValue(contracts);
    tx.contractVersion.findMany.mockResolvedValue(versions);

    const opts = await service.options("actor-1", "proj-1");
    expect(opts.insideContracts.map(item => item.id)).toEqual(["c-inside-valid"]);
    expect(opts.outsideContracts.map(item => item.id)).toEqual(["c-aff-valid"]);

    // Submitting Option A historical upward contract as inside_contract MUST be rejected
    tx.contract.findFirst.mockResolvedValueOnce(contracts[1]);
    tx.contractVersion.findFirst.mockResolvedValueOnce(versions[1]);
    await expect(
      service.register("actor-1", {
        openingTreatment: "included_in_opening",
        idempotencyKey: "key-upward-reject",
        projectId: "proj-1",
        sourceKind: "inside_contract",
        contractId: "c-upward-option-a",
        grossReturnedAmountYuan: "1000",
        netCashReceivedYuan: "1000",
        handlingFeeYuan: "0",
        receivedOn: "2026-12-05",
        reduceOriginalCost: false,
        evidenceReference: "历史对上误选",
        confirmationPassword: "secret"
      })
    ).rejects.toThrow(BadRequestException);

    // Submitting bridged change-supplement carrier as inside_contract MUST be rejected
    tx.contract.findFirst.mockResolvedValueOnce(contracts[2]);
    tx.contractVersion.findFirst.mockResolvedValueOnce(versions[2]);
    await expect(
      service.register("actor-1", {
        openingTreatment: "included_in_opening",
        idempotencyKey: "key-bridge-in-reject",
        projectId: "proj-1",
        sourceKind: "inside_contract",
        contractId: "c-bridged-inside",
        grossReturnedAmountYuan: "1000",
        netCashReceivedYuan: "1000",
        handlingFeeYuan: "0",
        receivedOn: "2026-12-05",
        reduceOriginalCost: false,
        evidenceReference: "桥接补充协议误选(表内)",
        confirmationPassword: "secret"
      })
    ).rejects.toThrow(BadRequestException);

    // Submitting bridged change-supplement carrier as outside_contract MUST be rejected
    tx.contract.findFirst.mockResolvedValueOnce(contracts[4]);
    tx.contractVersion.findFirst.mockResolvedValueOnce(versions[4]);
    await expect(
      service.register("actor-1", {
        openingTreatment: "included_in_opening",
        idempotencyKey: "key-bridge-aff-reject",
        projectId: "proj-1",
        sourceKind: "outside_contract",
        contractId: "c-bridged-aff",
        grossReturnedAmountYuan: "1000",
        netCashReceivedYuan: "1000",
        handlingFeeYuan: "0",
        receivedOn: "2026-12-05",
        reduceOriginalCost: false,
        evidenceReference: "桥接补充协议误选(表外)",
        confirmationPassword: "secret"
      })
    ).rejects.toThrow(BadRequestException);
  });

  it("preserves explicit status filter when includeReversed=false and returns empty set for status=reversed&includeReversed=false", async () => {
    const { service, tx } = makeService(["finance_accountant"], { custodianId: "other-custodian" });

    await service.list("actor-1", { status: "pending_review", includeReversed: "false" });
    expect(tx.projectCashReturnRegistration.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: "pending_review" })
      })
    );

    await service.list("actor-1", { status: "reversed", includeReversed: "false" });
    expect(tx.projectCashReturnRegistration.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: { in: [] } })
      })
    );

    await service.list("actor-1", { includeReversed: "false" });
    expect(tx.projectCashReturnRegistration.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: { not: "reversed" } })
      })
    );
  });

  it("queues fund_ledger review SMS on pending_review register/resubmit and returned SMS on returnRecord", async () => {
    const { service, tx, reviewNotifications } = makeService(["finance_staff"], {
      custodianId: "other-custodian",
      asOfDate: "2026-12-08"
    });
    (tx.projectCashReturnRegistration as Record<string, unknown>).create = jest.fn(
      async ({ data }: { data: Record<string, unknown> }) => ({
        ...data,
        createdAt: new Date("2026-12-08T01:00:00.000Z")
      })
    );
    (tx.projectCashReturnRegistration as Record<string, unknown>).findFirst = jest.fn().mockResolvedValue(null);

    const created = await service.register("actor-1", {
      openingTreatment: "included_in_opening",
      idempotencyKey: "cr-sms-1",
      projectId: "proj-1",
      sourceKind: "other",
      grossReturnedAmountYuan: "5000",
      netCashReceivedYuan: "5000",
      handlingFeeYuan: "0",
      receivedOn: "2026-12-05",
      reduceOriginalCost: false,
      evidenceReference: "历史回流凭据"
    });
    expect(created.status).toBe("pending_review");
    expect(reviewNotifications.queuePendingReview).toHaveBeenCalledWith(tx, {
      reviewKind: "project_cash_return",
      businessId: created.id,
      revision: 1,
      actorUserId: "actor-1"
    });
    expect(reviewNotifications.afterCommit).toHaveBeenCalledTimes(1);

    // Return by finance_director -> queueReturned + afterCommit
    const { service: dirSvc, tx: dirTx, reviewNotifications: dirNotices } = makeService(
      ["finance_director"],
      { custodianId: "other-custodian", asOfDate: "2026-12-08" }
    );
    const pendingRow = {
      id: "cr-sms-row",
      code: "XJH-20261208-001",
      status: "pending_review",
      revision: 1,
      openingTreatment: "included_in_opening",
      anchorAsOfDate: "2026-12-08",
      projectId: "proj-1",
      accountId: "acc-cash",
      sourceKind: "other",
      grossReturnedAmountCents: 500000n,
      handlingFeeAmountCents: 0n,
      netCashReceivedCents: 500000n,
      receivedOn: "2026-12-05",
      reduceOriginalCost: false,
      evidenceReference: "历史回流凭据",
      evidenceFileId: null,
      note: null,
      createdByUserId: "actor-1",
      createdAt: new Date("2026-12-08T01:00:00.000Z"),
      project: { id: "proj-1", code: "P1", name: "测试项目" },
      createdBy: { id: "actor-1", name: "出纳" },
      confirmedBy: null,
      returnedBy: null,
      cancelledBy: null,
      reversedBy: null
    };
    (dirTx.projectCashReturnRegistration as Record<string, unknown>).findUnique = jest
      .fn()
      .mockResolvedValue(pendingRow);
    (dirTx.projectCashReturnRegistration as Record<string, unknown>).update = jest
      .fn()
      .mockResolvedValue({ ...pendingRow, status: "returned" });
    (dirTx.projectCashReturnRegistration as Record<string, unknown>).findUniqueOrThrow = jest
      .fn()
      .mockResolvedValue({ ...pendingRow, status: "returned" });

    await dirSvc.returnRecord("dir-1", "cr-sms-row", {
      expectedRevision: 1,
      returnReason: "核对凭据"
    });
    expect(dirNotices.queueReturned).toHaveBeenCalledWith(dirTx, {
      reviewKind: "project_cash_return",
      businessId: "cr-sms-row",
      revision: 1,
      recipientUserId: "actor-1",
      actorUserId: "dir-1"
    });
    expect(dirNotices.afterCommit).toHaveBeenCalledTimes(1);

    // Resubmit by creator -> queuePendingReview(revision 2) + afterCommit
    (tx.projectCashReturnRegistration as Record<string, unknown>).findUnique = jest
      .fn()
      .mockResolvedValue({ ...pendingRow, status: "returned" });
    (tx.projectCashReturnRegistration as Record<string, unknown>).update = jest
      .fn()
      .mockResolvedValue({ ...pendingRow, status: "pending_review", revision: 2 });
    (tx.projectCashReturnRegistration as Record<string, unknown>).findUniqueOrThrow = jest
      .fn()
      .mockResolvedValue({ ...pendingRow, status: "pending_review", revision: 2 });
    reviewNotifications.queuePendingReview.mockClear();
    reviewNotifications.afterCommit.mockClear();

    await service.resubmit("actor-1", "cr-sms-row", {
      expectedRevision: 1,
      openingTreatment: "included_in_opening",
      projectId: "proj-1",
      sourceKind: "other",
      grossReturnedAmountYuan: "5000",
      netCashReceivedYuan: "5000",
      handlingFeeYuan: "0",
      receivedOn: "2026-12-05",
      reduceOriginalCost: false,
      evidenceReference: "补充历史回流凭据"
    });
    expect(reviewNotifications.queuePendingReview).toHaveBeenCalledWith(tx, {
      reviewKind: "project_cash_return",
      businessId: "cr-sms-row",
      revision: 2,
      actorUserId: "actor-1"
    });
    expect(reviewNotifications.afterCommit).toHaveBeenCalledTimes(1);
  });

  it("supports Channel 3 multi-project pool (attributionScope=company_pool) without projectId, minting projectStatus=pending pool batch", async () => {
    const { service, tx } = makeService(["comprehensive_director"], {
      custodianId: "actor-1",
      asOfDate: "2026-12-01",
      balanceYuan: "50000.0000"
    });
    const createdBatches: Array<Record<string, unknown>> = [];
    (tx as Record<string, unknown>).registeredFundAccount = {
      ...tx.registeredFundAccount,
      update: jest.fn().mockResolvedValue({})
    };
    (tx as Record<string, unknown>).publicCashCustody = {
      findUnique: jest.fn().mockResolvedValue({ currentCustodianId: "actor-1" })
    };
    (tx.fundAccountBalanceRegistration as Record<string, unknown>).create = jest
      .fn()
      .mockResolvedValue({ id: "reg-2", version: 2, balanceYuan: { toFixed: () => "148000.0000" } });
    (tx.fundAccountSourceBatch as Record<string, unknown>).createMany = jest
      .fn()
      .mockImplementation(async (args: { data: Array<Record<string, unknown>> }) => {
        createdBatches.push(...args.data);
        return { count: args.data.length };
      });
    (tx.fundAccountSourceBatch as Record<string, unknown>).create = jest
      .fn()
      .mockImplementation(async (args: { data: Record<string, unknown> }) => {
        const row = { id: "batch-pool-cr", ...args.data };
        createdBatches.push(row);
        return row;
      });
    (tx.projectCashReturnRegistration as Record<string, unknown>).findFirst = jest
      .fn()
      .mockResolvedValue(null);
    (tx.projectCashReturnRegistration as Record<string, unknown>).create = jest
      .fn()
      .mockImplementation(async (args: { data: Record<string, unknown> }) => ({
        id: "cr-pool-1",
        code: "XJHL-20261215-001",
        status: "confirmed",
        revision: 1,
        ...args.data
      }));
    (tx as Record<string, unknown>).$executeRaw = jest.fn().mockResolvedValue(1);

    // Rejects company_pool when reduceOriginalCost=true or projectId supplied
    await expect(
      service.register("actor-1", {
        attributionScope: "company_pool",
        projectId: "proj-1",
        sourceKind: "other",
        grossReturnedAmountYuan: "100000",
        netCashReceivedYuan: "98000",
        handlingFeeYuan: "2000",
        receivedOn: "2026-12-15",
        openingTreatment: "post_opening_add",
        reduceOriginalCost: false,
        evidenceReference: "多项目混池现金回流",
        idempotencyKey: "cr-pool-bad-1"
      })
    ).rejects.toThrow(BadRequestException);

    // Valid company_pool registration without projectId
    const res = await service.register("actor-1", {
      attributionScope: "company_pool",
      sourceKind: "other",
      counterpartyName: "混合项目回流班组",
      grossReturnedAmountYuan: "100000",
      netCashReceivedYuan: "98000",
      handlingFeeYuan: "2000",
      receivedOn: "2026-12-15",
      openingTreatment: "post_opening_add",
      reduceOriginalCost: false,
      evidenceReference: "多项目混池现金回流凭据",
      expectedRegistrationId: "reg-1",
      idempotencyKey: "cr-pool-ok-1"
    });
    expect(res.status).toBe("confirmed");
    const newPoolBatch = createdBatches.find(b => b.projectStatus === "pending");
    expect(newPoolBatch).toBeDefined();
    expect(newPoolBatch!.projectId).toBeNull();
  });

  it("returns top-level canRegister in options() when called without projectId for company_pool mode", async () => {
    const { service } = makeService(["comprehensive_director"], {
      custodianId: "actor-1",
      asOfDate: "2026-12-01",
      balanceYuan: "50000.0000"
    });
    const opts = await service.options("actor-1", undefined);
    expect(opts.canRegister).toBe(true);
    expect(opts.project).toBeNull();
    expect(opts.publicCash.canRegister).toBe(true);
  });
});
