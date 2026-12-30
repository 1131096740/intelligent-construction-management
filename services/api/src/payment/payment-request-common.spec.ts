import { BadRequestException, ConflictException } from "@nestjs/common";
import { lockPaymentRequestForUpdate, paymentSubjectForSigningSubject } from "./payment-request-common";
import { assertDirectPaymentApplicationCapacity } from "./payment-request-capacity";
import { createPaymentRequest } from "./payment-request-submission";

describe("payment-request-common and direct capacity regressions (P0-2 & P0-6)", () => {
  it("uses LEFT JOIN CompanyEntity so affiliate and custom party-A payments lock without returning null (P0-2)", async () => {
    let capturedSql = "";
    const lockedRow = {
      id: "pay-affiliate-1",
      code: "FK-AFF-001",
      projectId: "project-1",
      contractId: "contract-aff-1",
      contractTypeKey: "material_purchase",
      contractVersionId: "version-aff-1",
      paymentTermsVersionId: "terms-1",
      paymentTermsStageId: null,
      contractDueBasis: null,
      settlementId: null,
      signedSettlementId: null,
      sourceType: "signed_settlement",
      updatedAt: new Date("2026-07-01T00:00:00.000Z"),
      paymentSubjectType: "affiliate",
      signingSubjectType: "affiliate",
      companyEntityIdSnapshot: null,
      companyEntityNameSnapshot: null,
      companyEntityCreditCodeSnapshot: null,
      companyEntityVersionId: null,
      companyDirectoryIsActive: null,
      contractVersionStatus: "effective",
      contractProjectId: "project-1",
      status: "approval_pending",
      requestedAmountCents: 100_000n,
      approvedAmountCents: null,
      paidAmountCents: 0n,
      remainingWithdrawnCents: null
    };
    const tx = {
      $queryRaw: jest.fn(async (query: { strings?: readonly string[]; sql?: string }) => {
        capturedSql = query.sql ?? (query.strings ? query.strings.join("?") : String(query));
        return [lockedRow];
      })
    };

    const result = await lockPaymentRequestForUpdate(tx as never, "pay-affiliate-1");

    expect(capturedSql).toContain('LEFT JOIN "CompanyEntity"');
    expect(capturedSql).not.toContain('INNER JOIN "CompanyEntity"');
    expect(capturedSql).toContain('version."draftData" AS "contractVersionDraftData"');
    expect(result).toEqual(lockedRow);
    expect(result?.companyDirectoryIsActive).toBeNull();
  });

  it("does not double-count historical paid on generic contract direct payment (P0-6)", async () => {
    const confirmedAt = new Date("2026-06-01T00:00:00.000Z");
    const makeTx = (takeoverLevel: string, historicalPaidCents: bigint, historicalAdvancePaidCents: bigint) => ({
      $queryRaw: jest.fn().mockResolvedValue([]),
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: {
        findFirst: jest.fn().mockResolvedValue({
          id: "takeover-1",
          contractId: "contract-1",
          contractVersionId: "version-1",
          paymentTermsVersionId: "terms-1",
          takeoverLevel,
          takeoverStatus: "confirmed",
          historicalBalanceConfirmedAt: confirmedAt,
          historicalSettledCents: 0n,
          historicalApprovalPendingPaymentCents: 0n,
          historicalApprovedPendingPaymentCents: 0n,
          historicalPaidCents,
          historicalProxyPaidCents: 0n,
          historicalAdvancePaidCents,
          historicalAdvanceDeductedCents: 0n,
          historicalRetentionWithheldCents: 0n,
          historicalRetentionReleasedCents: 0n,
          otherConfirmedOccupancyCents: 0n
        })
      }
    });
    const version = {
      id: "version-1",
      contractId: "contract-1",
      amountCents: 1_000_000n,
      amountLimitType: "fixed",
      effectiveAt: new Date("2026-05-01T00:00:00.000Z")
    };
    const stage = {
      id: "stage-1",
      paymentTermsVersionId: "terms-1",
      stageType: "progress",
      basis: "contract_amount",
      ratioBps: 10000,
      fixedAmountCents: null,
      triggerAnchor: "contract_effective",
      dueDays: 0,
      allowsEarlyPayment: true,
      allowsInstallments: true
    };

    // Simple takeover generic contract: 10,000 yuan total, 5,000 yuan historical paid -> 5,000 yuan remaining.
    await expect(
      assertDirectPaymentApplicationCapacity(makeTx("A", 500_000n, 0n) as never, version, stage, 500_000n, null)
    ).resolves.toBeUndefined();
    await expect(
      assertDirectPaymentApplicationCapacity(makeTx("A", 500_000n, 0n) as never, version, stage, 500_001n, null)
    ).rejects.toThrow("当前最多可申请 5,000.00 元");

    // NONE-level takeover where historicalPaidCents already includes historicalAdvancePaidCents.
    await expect(
      assertDirectPaymentApplicationCapacity(makeTx("NONE", 500_000n, 500_000n) as never, version, stage, 500_000n, null)
    ).resolves.toBeUndefined();

    // P0-5: takeoverLevel='A' historical advance deducted by legacy Settlement must NOT evaporate from contract ceiling.
    const makeDeductedTx = (
      takeoverLevel: string,
      historicalPaidCents: bigint,
      historicalAdvancePaidCents: bigint,
      historicalAdvanceDeductedCents: bigint
    ) => {
      const tx = makeTx(takeoverLevel, historicalPaidCents, historicalAdvancePaidCents);
      tx.contractTakeover.findFirst.mockResolvedValue({
        id: "takeover-deducted",
        contractId: "contract-1",
        contractVersionId: "version-1",
        paymentTermsVersionId: "terms-1",
        takeoverLevel,
        takeoverStatus: "confirmed",
        historicalBalanceConfirmedAt: confirmedAt,
        historicalSettledCents: 0n,
        historicalApprovalPendingPaymentCents: 0n,
        historicalApprovedPendingPaymentCents: 0n,
        historicalPaidCents,
        historicalProxyPaidCents: 0n,
        historicalAdvancePaidCents,
        historicalAdvanceDeductedCents,
        historicalRetentionWithheldCents: 0n,
        historicalRetentionReleasedCents: 0n,
        otherConfirmedOccupancyCents: 0n
      });
      return tx;
    };
    await expect(
      assertDirectPaymentApplicationCapacity(
        makeDeductedTx("A", 0n, 400_000n, 400_000n) as never,
        version,
        stage,
        600_000n,
        null
      )
    ).resolves.toBeUndefined();
    await expect(
      assertDirectPaymentApplicationCapacity(
        makeDeductedTx("A", 0n, 400_000n, 400_000n) as never,
        version,
        stage,
        600_001n,
        null
      )
    ).rejects.toThrow("当前最多可申请 6,000.00 元");
    // NONE level still does not double-count when historicalAdvanceDeductedCents > 0.
    await expect(
      assertDirectPaymentApplicationCapacity(
        makeDeductedTx("NONE", 400_000n, 400_000n, 400_000n) as never,
        version,
        stage,
        600_000n,
        null
      )
    ).resolves.toBeUndefined();
  });

  it("blocks upward signingSubjectType from initiating outbound payment requests (#626)", () => {
    expect(() => paymentSubjectForSigningSubject(undefined, "upward")).toThrow(
      "对上合同不产生对外付款申请，严禁发起对外付款"
    );
    expect(() => paymentSubjectForSigningSubject("our_company", "upward")).toThrow(
      "对上合同不产生对外付款申请，严禁发起对外付款"
    );
  });

  it("blocks Option A historical upward draftData even when signingSubjectType is our_company (#682)", async () => {
    const upwardDraftData = {
      historicalTakeover: true,
      relationship: "upward",
      simpleTakeover: { entry: "simple_takeover" },
      historicalUpwardAuthority: {
        companyEntityId: "company-1",
        companyEntityVersionId: "company-v1",
        companyName: "我方公司",
        affiliate: {
          assignmentId: "aff-1",
          businessPartyVersionId: "bp-v1",
          name: "施工企业甲"
        }
      }
    };

    expect(() =>
      paymentSubjectForSigningSubject(undefined, "our_company", upwardDraftData)
    ).toThrow("对上合同不产生对外付款申请，严禁发起对外付款");
    expect(() =>
      paymentSubjectForSigningSubject("our_company", "our_company", upwardDraftData)
    ).toThrow("对上合同不产生对外付款申请，严禁发起对外付款");
    expect(
      paymentSubjectForSigningSubject("our_company", "our_company", {
        historicalTakeover: true,
        relationship: "inside"
      })
    ).toBe("our_company");

    const baseDeps = (tx: Record<string, unknown>) =>
      ({
        prisma: { $transaction: jest.fn((cb: (client: unknown) => unknown) => cb(tx)) },
        assertSettlementEffective: jest.fn(),
        amount: { assertCanRequest: jest.fn() },
        audit: { record: jest.fn() },
        businessEntry: undefined,
        approvalNotifications: undefined,
        takeoverBalances: undefined
      }) as never;

    // 1. settlement path selects draftData and rejects
    const settlementVersionFindUnique = jest.fn().mockResolvedValue({
      signingSubjectType: "our_company",
      draftData: upwardDraftData
    });
    const txSettlement = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "st-1",
          projectId: "proj-1",
          contractId: "c-up-1",
          contractVersionId: "v-up-1",
          paymentTermsVersionId: "pt-1",
          status: "effective",
          payableAmountCents: 10000n,
          paidAmountCents: 0n
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({ contractTypeKey: "labor_subcontract" })
      },
      contractVersion: { findUnique: settlementVersionFindUnique }
    };
    await expect(
      createPaymentRequest(
        baseDeps(txSettlement),
        { sourceType: "settlement", settlementId: "st-1", code: "FK-UP-1", requestedAmountCents: "1000" },
        "user-1"
      )
    ).rejects.toThrow("对上合同不产生对外付款申请，严禁发起对外付款");
    expect(settlementVersionFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ signingSubjectType: true, draftData: true })
      })
    );

    // 2. signed_settlement path selects draftData and rejects
    const signedVersionFindFirst = jest.fn().mockResolvedValue({
      id: "v-up-1",
      signingSubjectType: "our_company",
      draftData: upwardDraftData
    });
    const txSigned = {
      signedContractSettlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "ss-1",
          projectId: "proj-1",
          contractId: "c-up-1",
          contractKind: "downstream",
          state: "confirmed"
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          projectId: "proj-1",
          contractTypeKey: "labor_subcontract",
          voidedAt: null
        })
      },
      contractVersion: { findFirst: signedVersionFindFirst },
      paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue({ id: "pt-1" }) }
    };
    await expect(
      createPaymentRequest(
        baseDeps(txSigned),
        { sourceType: "signed_settlement", signedSettlementId: "ss-1", code: "FK-UP-2", requestedAmountCents: "1000" },
        "user-1"
      )
    ).rejects.toThrow("对上合同不产生对外付款申请，严禁发起对外付款");
    expect(signedVersionFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ signingSubjectType: true, draftData: true })
      })
    );

    // 3. contract_due path selects draftData and rejects
    const dueVersionFindUnique = jest.fn().mockResolvedValue({
      id: "v-up-1",
      contractId: "c-up-1",
      status: "effective",
      amountCents: 100000n,
      amountYuan: null,
      amountLimitType: "capped",
      effectiveAt: new Date("2026-12-01T00:00:00.000Z"),
      settlementMode: "direct_payment",
      settlementModeConfirmedAt: new Date("2026-12-01T00:00:00.000Z"),
      settlementModeConfirmedByUserId: "u-dir",
      numericProtocolVersion: 1,
      signingSubjectType: "our_company",
      draftData: upwardDraftData
    });
    const txDue = { contractVersion: { findUnique: dueVersionFindUnique } };
    await expect(
      createPaymentRequest(
        baseDeps(txDue),
        { sourceType: "contract_due", contractVersionId: "v-up-1", code: "FK-UP-3", requestedAmountCents: "1000" },
        "user-1"
      )
    ).rejects.toThrow("对上合同不产生对外付款申请，严禁发起对外付款");
    expect(dueVersionFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ signingSubjectType: true, draftData: true })
      })
    );

    // 4. contract_advance path passes draftData and rejects
    const advVersionFindUnique = jest.fn().mockResolvedValue({
      id: "v-up-1",
      contractId: "c-up-1",
      status: "effective",
      amountCents: 100000n,
      amountYuan: null,
      amountLimitType: "capped",
      numericProtocolVersion: 1,
      draftData: upwardDraftData,
      effectiveAt: new Date("2026-12-01T00:00:00.000Z"),
      settlementMode: "settlement_required",
      signingSubjectType: "our_company"
    });
    const txAdv = { contractVersion: { findUnique: advVersionFindUnique } };
    await expect(
      createPaymentRequest(
        baseDeps(txAdv),
        { sourceType: "contract_advance", contractVersionId: "v-up-1", code: "FK-UP-4", requestedAmountCents: "1000" },
        "user-1"
      )
    ).rejects.toThrow("对上合同不产生对外付款申请，严禁发起对外付款");
  });

  it("blocks simpleForm/contractBasics upward markers and v2 changed historical upward contracts via ContractTakeover root", async () => {
    const rootUpwardDraft = {
      historicalTakeover: true,
      relationship: "upward",
      simpleTakeover: { entry: "simple_takeover" },
      historicalUpwardAuthority: {
        companyEntityId: "company-1",
        companyEntityVersionId: "company-v1",
        companyName: "我方公司",
        affiliate: {
          assignmentId: "aff-1",
          businessPartyVersionId: "bp-v1",
          name: "施工企业甲"
        }
      }
    };

    expect(() =>
      paymentSubjectForSigningSubject("our_company", "our_company", {
        simpleForm: { contractRelationship: "upward" }
      })
    ).toThrow("对上合同不产生对外付款申请，严禁发起对外付款");
    expect(() =>
      paymentSubjectForSigningSubject("our_company", "our_company", {
        contractBasics: { relationship: "upward" }
      })
    ).toThrow("对上合同不产生对外付款申请，严禁发起对外付款");
    expect(() =>
      paymentSubjectForSigningSubject("our_company", "our_company", {}, rootUpwardDraft)
    ).toThrow("对上合同不产生对外付款申请，严禁发起对外付款");

    const baseDeps = (tx: Record<string, unknown>) =>
      ({
        prisma: { $transaction: jest.fn((cb: (client: unknown) => unknown) => cb(tx)) },
        assertSettlementEffective: jest.fn(),
        amount: { assertCanRequest: jest.fn() },
        audit: { record: jest.fn() },
        businessEntry: undefined,
        approvalNotifications: undefined,
        takeoverBalances: undefined
      }) as never;

    const takeoverMocks = {
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          { contractId: "c-up-v2", contractVersionId: "v-up-root" }
        ])
      }
    };
    const rootFindMany = jest.fn().mockResolvedValue([
      { id: "v-up-root", draftData: rootUpwardDraft }
    ]);

    // 1. settlement on v2 wiped draftData
    await expect(
      createPaymentRequest(
        baseDeps({
          $queryRaw: jest.fn().mockResolvedValue([]),
          settlement: {
            findUnique: jest.fn().mockResolvedValue({
              id: "st-v2",
              projectId: "proj-1",
              contractId: "c-up-v2",
              contractVersionId: "v-up-2",
              paymentTermsVersionId: "pt-1",
              status: "effective",
              payableAmountCents: 10000n,
              paidAmountCents: 0n
            })
          },
          contract: { findUnique: jest.fn().mockResolvedValue({ contractTypeKey: "labor_subcontract" }) },
          contractVersion: {
            findUnique: jest.fn().mockResolvedValue({ signingSubjectType: "our_company", draftData: {} }),
            findMany: rootFindMany
          },
          ...takeoverMocks
        }),
        { sourceType: "settlement", settlementId: "st-v2", code: "FK-V2-1", requestedAmountCents: "1000" },
        "user-1"
      )
    ).rejects.toThrow("对上合同不产生对外付款申请，严禁发起对外付款");

    // 2. signed_settlement on v2 wiped draftData
    await expect(
      createPaymentRequest(
        baseDeps({
          signedContractSettlement: {
            findUnique: jest.fn().mockResolvedValue({
              id: "ss-v2",
              projectId: "proj-1",
              contractId: "c-up-v2",
              contractKind: "downstream",
              state: "confirmed"
            })
          },
          contract: {
            findUnique: jest.fn().mockResolvedValue({
              projectId: "proj-1",
              contractTypeKey: "labor_subcontract",
              voidedAt: null
            })
          },
          contractVersion: {
            findFirst: jest.fn().mockResolvedValue({ id: "v-up-2", signingSubjectType: "our_company", draftData: {} }),
            findMany: rootFindMany
          },
          paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue({ id: "pt-1" }) },
          ...takeoverMocks
        }),
        { sourceType: "signed_settlement", signedSettlementId: "ss-v2", code: "FK-V2-2", requestedAmountCents: "1000" },
        "user-1"
      )
    ).rejects.toThrow("对上合同不产生对外付款申请，严禁发起对外付款");

    // 3. contract_due on v2 wiped draftData
    await expect(
      createPaymentRequest(
        baseDeps({
          contractVersion: {
            findUnique: jest.fn().mockResolvedValue({
              id: "v-up-2",
              contractId: "c-up-v2",
              status: "effective",
              amountCents: 100000n,
              amountYuan: null,
              amountLimitType: "capped",
              effectiveAt: new Date("2026-12-01T00:00:00.000Z"),
              settlementMode: "direct_payment",
              settlementModeConfirmedAt: new Date("2026-12-01T00:00:00.000Z"),
              settlementModeConfirmedByUserId: "u-dir",
              numericProtocolVersion: 1,
              signingSubjectType: "our_company",
              draftData: {}
            }),
            findMany: rootFindMany
          },
          ...takeoverMocks
        }),
        { sourceType: "contract_due", contractVersionId: "v-up-2", code: "FK-V2-3", requestedAmountCents: "1000" },
        "user-1"
      )
    ).rejects.toThrow("对上合同不产生对外付款申请，严禁发起对外付款");

    // 4. contract_advance on v2 wiped draftData
    await expect(
      createPaymentRequest(
        baseDeps({
          contractVersion: {
            findUnique: jest.fn().mockResolvedValue({
              id: "v-up-2",
              contractId: "c-up-v2",
              status: "effective",
              amountCents: 100000n,
              amountYuan: null,
              amountLimitType: "capped",
              numericProtocolVersion: 1,
              draftData: {},
              effectiveAt: new Date("2026-12-01T00:00:00.000Z"),
              settlementMode: "settlement_required",
              signingSubjectType: "our_company"
            }),
            findMany: rootFindMany
          },
          ...takeoverMocks
        }),
        { sourceType: "contract_advance", contractVersionId: "v-up-2", code: "FK-V2-4", requestedAmountCents: "1000" },
        "user-1"
      )
    ).rejects.toThrow("对上合同不产生对外付款申请，严禁发起对外付款");
  });

  it("rejects upward contract settlement with 400 before 409 even when opening settlement status is paid", async () => {
    const assertSettlementEffective = jest.fn((status: string) => {
      if (status !== "effective" && status !== "partially_paid") {
        throw new ConflictException("当前结算尚未归档生效，不能发起付款申请");
      }
    });
    const baseDeps = (tx: Record<string, unknown>) =>
      ({
        prisma: { $transaction: jest.fn((cb: (client: unknown) => unknown) => cb(tx)) },
        assertSettlementEffective,
        amount: { assertCanRequest: jest.fn() },
        audit: { record: jest.fn() },
        businessEntry: undefined,
        approvalNotifications: undefined,
        takeoverBalances: undefined
      }) as never;

    const upwardDraftData = {
      historicalTakeover: true,
      relationship: "upward",
      simpleForm: { contractRelationship: "upward" }
    };

    // 1. Direct upward takeover opening settlement in paid status -> 400 BadRequestException (not 409)
    await expect(
      createPaymentRequest(
        baseDeps({
          settlement: {
            findUnique: jest.fn().mockResolvedValue({
              id: "st-up-paid",
              projectId: "proj-1",
              contractId: "c-up-paid",
              contractVersionId: "v-up-paid",
              paymentTermsVersionId: "pt-1",
              status: "paid",
              payableAmountCents: 8000000n,
              paidAmountCents: 8000000n
            })
          },
          contractVersion: {
            findUnique: jest.fn().mockResolvedValue({
              signingSubjectType: "our_company",
              draftData: upwardDraftData
            })
          }
        }),
        { sourceType: "settlement", settlementId: "st-up-paid", code: "FK-UP-PAID-1", requestedAmountCents: "100000" },
        "user-1"
      )
    ).rejects.toThrow(new BadRequestException("对上合同不产生对外付款申请，严禁发起对外付款"));

    // 2. Upward takeover v2 settlement (wiped draftData) in paid status -> 400 via takeover root draftData
    await expect(
      createPaymentRequest(
        baseDeps({
          settlement: {
            findUnique: jest.fn().mockResolvedValue({
              id: "st-up-v2-paid",
              projectId: "proj-1",
              contractId: "c-up-v2",
              contractVersionId: "v-up-2",
              paymentTermsVersionId: "pt-1",
              status: "paid",
              payableAmountCents: 8000000n,
              paidAmountCents: 8000000n
            })
          },
          contractVersion: {
            findUnique: jest.fn().mockResolvedValue({
              signingSubjectType: "our_company",
              draftData: {}
            }),
            findMany: jest.fn().mockResolvedValue([{ id: "v-up-root", draftData: upwardDraftData }])
          },
          contractTakeover: {
            findMany: jest.fn().mockResolvedValue([{ contractId: "c-up-v2", contractVersionId: "v-up-root" }])
          }
        }),
        { sourceType: "settlement", settlementId: "st-up-v2-paid", code: "FK-UP-PAID-2", requestedAmountCents: "100000" },
        "user-1"
      )
    ).rejects.toThrow(new BadRequestException("对上合同不产生对外付款申请，严禁发起对外付款"));

    // 3. Downstream settlement in paid status still throws 409 ConflictException
    await expect(
      createPaymentRequest(
        baseDeps({
          settlement: {
            findUnique: jest.fn().mockResolvedValue({
              id: "st-down-paid",
              projectId: "proj-1",
              contractId: "c-down-1",
              contractVersionId: "v-down-1",
              paymentTermsVersionId: "pt-1",
              status: "paid",
              payableAmountCents: 8000000n,
              paidAmountCents: 8000000n
            })
          },
          contractVersion: {
            findUnique: jest.fn().mockResolvedValue({
              signingSubjectType: "our_company",
              draftData: { historicalTakeover: true, relationship: "inside" }
            })
          }
        }),
        { sourceType: "settlement", settlementId: "st-down-paid", code: "FK-DOWN-PAID-1", requestedAmountCents: "100000" },
        "user-1"
      )
    ).rejects.toThrow(new ConflictException("当前结算尚未归档生效，不能发起付款申请"));
  });

  it("P1-E: rejects payment submission for voided contracts across both settlement and contract_due entry points", async () => {
    const voidedAt = new Date("2026-12-20T00:00:00.000Z");
    const makeDeps = (tx: Record<string, unknown>) =>
      ({
        prisma: { $transaction: jest.fn((cb: (client: unknown) => unknown) => cb(tx)) },
        audit: { record: jest.fn() },
        amount: { assertCanRequest: jest.fn() },
        assertSettlementEffective: jest.fn(),
        businessEntry: undefined,
        approvalNotifications: undefined,
        takeoverBalances: undefined
      }) as never;

    // 1. sourceType='settlement' on voided contract => MUST reject
    await expect(
      createPaymentRequest(
        makeDeps({
          $queryRaw: jest.fn().mockResolvedValue([{ id: "c-void" }]),
          settlement: {
            findUnique: jest.fn().mockResolvedValue({
              id: "set-void-1",
              projectId: "proj-1",
              contractId: "c-void",
              contractVersionId: "cv-void",
              paymentTermsVersionId: "ptv-void",
              status: "effective",
              payableAmountCents: 100_000n,
              paidAmountCents: 0n
            })
          },
          contract: {
            findUnique: jest.fn().mockResolvedValue({
              contractTypeKey: "labor_subcontract",
              voidedAt
            })
          }
        }),
        {
          sourceType: "settlement",
          settlementId: "set-void-1",
          code: "FK-VOID-SET",
          requestedAmountCents: "5000"
        },
        "user-1"
      )
    ).rejects.toThrow("关联合同已作废，不能发起付款申请");

    // 2. sourceType='contract_due' on voided contract => MUST reject
    await expect(
      createPaymentRequest(
        makeDeps({
          $queryRaw: jest.fn().mockResolvedValue([{ id: "c-void" }]),
          contractVersion: {
            findUnique: jest.fn().mockResolvedValue({
              id: "cv-void-2",
              contractId: "c-void",
              status: "effective",
              amountCents: 100_000n,
              amountYuan: null,
              amountLimitType: "capped",
              effectiveAt: new Date("2026-12-01T00:00:00.000Z"),
              settlementMode: "direct_payment",
              settlementModeConfirmedAt: new Date("2026-12-01T00:00:00.000Z"),
              settlementModeConfirmedByUserId: "director-1",
              numericProtocolVersion: 1,
              signingSubjectType: "our_company",
              draftData: {}
            })
          },
          contractTakeover: { findMany: jest.fn().mockResolvedValue([]) },
          contract: {
            findUnique: jest.fn().mockResolvedValue({
              projectId: "proj-1",
              contractTypeKey: "generic_contract",
              voidedAt
            })
          }
        }),
        {
          sourceType: "contract_due",
          contractVersionId: "cv-void-2",
          paymentTermsStageId: "stage-1",
          code: "FK-VOID-DUE",
          requestedAmountCents: "5000"
        },
        "user-1"
      )
    ).rejects.toThrow("关联合同已作废，不能发起付款申请");
  });
});
