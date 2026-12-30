import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  readSimpleForm,
  SIMPLE_FORM_KEY
} from "../contract-html-document/contract-simple-workbench.types";
import {
  ContractTypeCorrectionService,
  evaluateEffectiveTypeCorrectionContext
} from "./contract-type-correction.service";

const EFFECTIVE_AT = new Date("2026-06-01T00:00:00.000Z");

function buildContract(overrides: Record<string, unknown> = {}) {
  return {
    id: "contract-1",
    projectId: "project-1",
    source: "system",
    code: "HT-2026-001",
    name: "专项技术咨询合同",
    counterparty: "咨询公司甲",
    contractTypeKey: "other",
    ownerUserId: "staff-1",
    voidedAt: null,
    settlementClosedAt: null,
    finalSettlementId: null,
    ...overrides
  };
}

function buildVersion(overrides: Record<string, unknown> = {}) {
  return {
    id: "version-1",
    contractId: "contract-1",
    versionNo: 1,
    changeType: "original",
    status: "effective",
    effectiveAt: EFFECTIVE_AT,
    numericProtocolVersion: 2,
    signingSubjectType: "our_company",
    settlementMode: "settlement_required",
    settlementModeSource: "rule",
    settlementModeConfirmedByUserId: null,
    settlementModeConfirmedAt: null,
    amountCents: 10000000n,
    amountYuan: new Prisma.Decimal("100000.0000"),
    amountLimitType: "capped",
    draftRevision: 3,
    documentContentRevision: 2,
    documentContentFingerprint: "fp-unchanged-123",
    draftData: {
      [SIMPLE_FORM_KEY]: {
        contractName: "专项技术咨询合同",
        contractTypeKey: "other",
        advanceLimitYuan: "20000",
        paymentTermsText: "验收合格后一次性支付"
      },
      contractBasics: {
        relationship: "inside",
        businessType: "other"
      },
      richBody: {
        title: "合同正文",
        html: "<p>正文不可动</p>",
        revision: 2
      }
    },
    ...overrides
  };
}

function createHarness(options?: {
  contract?: Record<string, unknown> | null;
  version?: Record<string, unknown> | null;
  isSuperAdmin?: boolean;
  isGlobalDirector?: boolean;
  actorActive?: boolean;
  projectActive?: boolean;
  counts?: Partial<
    Record<
      | "contractVersion"
      | "settlement"
      | "settlementDraft"
      | "signedContractSettlement"
      | "paymentRequest"
      | "paymentPlanItem"
      | "contractSignedChange"
      | "contractWorkCompletion"
      | "contractTakeover"
      | "contractEconomicReview"
      | "temporaryContractAdvanceContractConversion"
      | "contractProxyExecution"
      | "projectProxyPayment",
      number
    >
  >;
  terms?: { id: string; originalText: string } | null;
  termsStageCount?: number;
  passwordError?: Error;
}) {
  const contract = options?.contract === undefined ? buildContract() : options.contract;
  const version = options?.version === undefined ? buildVersion() : options.version;
  const isSuperAdmin = options?.isSuperAdmin ?? false;
  const isGlobalDirector = options?.isGlobalDirector ?? true;
  const actorActive = options?.actorActive ?? true;
  const projectActive = options?.projectActive ?? true;
  const counts = {
    contractVersion: 1,
    settlement: 0,
    settlementDraft: 0,
    signedContractSettlement: 0,
    paymentRequest: 0,
    paymentPlanItem: 0,
    contractSignedChange: 0,
    contractWorkCompletion: 0,
    contractTakeover: 0,
    contractEconomicReview: 0,
    temporaryContractAdvanceContractConversion: 0,
    contractProxyExecution: 0,
    projectProxyPayment: 0,
    ...(options?.counts ?? {})
  };
  const terms =
    options?.terms === undefined
      ? { id: "terms-1", originalText: "按验收确认后付款" }
      : options.terms;
  const termsStageCount = options?.termsStageCount ?? 0;

  const events: string[] = [];

  const positionFindUnique = jest.fn(async ({ where }: { where: { key: string } }) => {
    if (where.key === "super_admin") return { id: "pos-super-admin" };
    if (where.key === "contract_director") return { id: "pos-contract-director" };
    return null;
  });

  const positionFindMany = jest.fn(async ({ where }: { where: { id: { in: string[] } } }) => {
    const out: Array<{ id: string; key: string }> = [];
    if (where.id.in.includes("pos-super-admin")) {
      out.push({ id: "pos-super-admin", key: "super_admin" });
    }
    if (where.id.in.includes("pos-contract-director")) {
      out.push({ id: "pos-contract-director", key: "contract_director" });
    }
    return out;
  });

  const userPositionFindFirst = jest.fn(
    async ({ where }: { where: { positionId: string; projectId: null } }) => {
      if (where.positionId === "pos-super-admin") {
        return isSuperAdmin ? { id: "up-sa" } : null;
      }
      if (where.positionId === "pos-contract-director" && where.projectId === null) {
        return isGlobalDirector ? { id: "up-cd" } : null;
      }
      return null;
    }
  );

  const userPositionFindMany = jest.fn(async () => {
    const rows: Array<{ positionId: string }> = [];
    if (isSuperAdmin) rows.push({ positionId: "pos-super-admin" });
    if (isGlobalDirector) rows.push({ positionId: "pos-contract-director" });
    return rows;
  });

  const userFindUnique = jest.fn(async () => ({
    isActive: actorActive,
    passwordHash: "hashed-pw"
  }));

  const contractUpdate = jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
    ...contract,
    ...data
  }));
  const versionUpdate = jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
    ...version,
    ...data
  }));

  let queryRawCall = 0;
  const tx = {
    user: { findUnique: userFindUnique },
    position: { findUnique: positionFindUnique, findMany: positionFindMany },
    userPosition: { findFirst: userPositionFindFirst, findMany: userPositionFindMany },
    project: {
      findUnique: jest.fn(async () =>
        projectActive ? { id: "project-1", isActive: true } : { id: "project-1", isActive: false }
      )
    },
    contract: {
      update: contractUpdate
    },
    contractVersion: {
      findUnique: jest.fn(async () =>
        version ? { id: version.id, contractId: version.contractId } : null
      ),
      count: jest.fn(async () => counts.contractVersion),
      update: versionUpdate
    },
    settlement: { count: jest.fn(async () => counts.settlement) },
    settlementDraft: { count: jest.fn(async () => counts.settlementDraft) },
    signedContractSettlement: {
      count: jest.fn(async () => counts.signedContractSettlement)
    },
    paymentRequest: { count: jest.fn(async () => counts.paymentRequest) },
    paymentPlanItem: { count: jest.fn(async () => counts.paymentPlanItem) },
    contractSignedChange: {
      count: jest.fn(async () => counts.contractSignedChange)
    },
    contractWorkCompletion: {
      count: jest.fn(async () => counts.contractWorkCompletion)
    },
    contractTakeover: { count: jest.fn(async () => counts.contractTakeover) },
    contractEconomicReview: {
      count: jest.fn(async () => counts.contractEconomicReview)
    },
    temporaryContractAdvanceContractConversion: {
      count: jest.fn(async () => counts.temporaryContractAdvanceContractConversion)
    },
    contractProxyExecution: {
      count: jest.fn(async () => counts.contractProxyExecution)
    },
    projectProxyPayment: {
      count: jest.fn(async () => counts.projectProxyPayment)
    },
    paymentTermsVersion: {
      findFirst: jest.fn(async () => terms)
    },
    paymentTermsStage: {
      count: jest.fn(async () => termsStageCount)
    },
    $queryRaw: jest.fn(async () => {
      queryRawCall += 1;
      if (queryRawCall === 1) return contract ? [contract] : [];
      if (queryRawCall === 2) return version ? [version] : [];
      return [];
    })
  };

  const prisma = {
    ...tx,
    $transaction: jest.fn(
      async (callback: (client: typeof tx) => Promise<unknown>) => {
        events.push("tx:start");
        queryRawCall = 0;
        const result = await callback(tx);
        events.push("tx:end");
        return result;
      }
    )
  };

  const auth = {
    preparePasswordConfirmation: jest.fn(async () => {
      events.push("auth:preparePasswordConfirmation");
      if (options?.passwordError) {
        throw options.passwordError;
      }
      return { passwordHash: "hashed-pw" };
    }),
    assertConfirmedPasswordInTransaction: jest.fn(async () => {
      events.push("auth:assertConfirmedPasswordInTransaction");
      return { ok: true as const };
    }),
    confirmPassword: jest.fn()
  };

  const audit = {
    record: jest.fn(async () => undefined)
  };

  const service = new ContractTypeCorrectionService(
    prisma as never,
    auth as never,
    audit as never
  );

  return {
    service,
    prisma,
    tx,
    auth,
    audit,
    events,
    contractUpdate,
    versionUpdate
  };
}

describe("ContractTypeCorrectionService", () => {
  it("corrects zero-activity effective other contract to general_direct_payment atomically, runs bcrypt outside tx, syncs simpleForm/contractBasics, preserves immutable fields, and records AuditLog", async () => {
    const h = createHarness();
    const result = await h.service.correctType("version-1", "director-1", {
      targetContractTypeKey: "general_direct_payment",
      reason: "该合同实际为免结算一次性咨询服务，原录入误选为其他合同",
      confirmationPassword: "correct-password"
    });

    expect(result).toMatchObject({
      contractId: "contract-1",
      contractVersionId: "version-1",
      previousContractTypeKey: "other",
      contractTypeKey: "general_direct_payment",
      previousSettlementMode: "settlement_required",
      settlementMode: "direct_payment",
      settlementModeSource: "contract_director",
      settlementModeConfirmedByUserId: "director-1",
      reason: "该合同实际为免结算一次性咨询服务，原录入误选为其他合同"
    });

    // Password hashing MUST run BEFORE entering DB transaction / row locks.
    expect(h.events).toEqual([
      "auth:preparePasswordConfirmation",
      "tx:start",
      "auth:assertConfirmedPasswordInTransaction",
      "tx:end"
    ]);
    expect(h.auth.confirmPassword).not.toHaveBeenCalled();

    // Contract update ONLY touches contractTypeKey.
    expect(h.contractUpdate).toHaveBeenCalledWith({
      where: { id: "contract-1" },
      data: { contractTypeKey: "general_direct_payment" }
    });

    // ContractVersion update touches settlementMode metadata + synced draftData ONLY.
    expect(h.versionUpdate).toHaveBeenCalledTimes(1);
    const versionUpdateArg = h.versionUpdate.mock.calls[0][0];
    expect(Object.keys(versionUpdateArg.data).sort()).toEqual([
      "draftData",
      "settlementMode",
      "settlementModeConfirmedAt",
      "settlementModeConfirmedByUserId",
      "settlementModeSource"
    ]);
    expect(versionUpdateArg.data.settlementMode).toBe("direct_payment");
    expect(versionUpdateArg.data.settlementModeSource).toBe("contract_director");
    expect(versionUpdateArg.data.settlementModeConfirmedByUserId).toBe("director-1");
    const updatedDraft = versionUpdateArg.data.draftData as Record<string, unknown>;
    expect(updatedDraft[SIMPLE_FORM_KEY]).toMatchObject({
      contractName: "专项技术咨询合同",
      contractTypeKey: "general_direct_payment"
    });
    expect(updatedDraft[SIMPLE_FORM_KEY]).not.toHaveProperty(
      "advanceLimitYuan"
    );
    expect(updatedDraft.contractBasics).toEqual({
      relationship: "inside",
      businessType: "general_direct_payment"
    });
    expect(updatedDraft.richBody).toEqual({
      title: "合同正文",
      html: "<p>正文不可动</p>",
      revision: 2
    });

    expect(h.audit.record).toHaveBeenCalledWith(
      h.tx,
      expect.objectContaining({
        actorUserId: "director-1",
        action: "contract.effective_type.correct",
        businessType: "contract_version",
        businessId: "version-1",
        metadata: expect.objectContaining({
          previousContractTypeKey: "other",
          contractTypeKey: "general_direct_payment",
          previousSettlementMode: "settlement_required",
          settlementMode: "direct_payment",
          reason: "该合同实际为免结算一次性咨询服务，原录入误选为其他合同"
        })
      })
    );
  });

  it("reverse-corrects general_direct_payment -> other and keeps readSimpleForm in sync without split", async () => {
    const h = createHarness({
      contract: buildContract({ contractTypeKey: "general_direct_payment" }),
      version: buildVersion({
        settlementMode: "direct_payment",
        draftData: {
          [SIMPLE_FORM_KEY]: {
            contractName: "专项技术咨询合同",
            contractTypeKey: "general_direct_payment",
            paymentTermsText: "按期结算付款"
          },
          contractBasics: {
            relationship: "inside",
            businessType: "general_direct_payment"
          }
        }
      }),
      // Switching back to other does NOT require stageless payment terms
      terms: null
    });

    const result = await h.service.correctType("version-1", "director-1", {
      targetContractTypeKey: "other",
      reason: "需按季度办理工程结算，纠偏回其他合同",
      confirmationPassword: "correct-password"
    });
    expect(result.contractTypeKey).toBe("other");
    expect(result.settlementMode).toBe("settlement_required");

    const updatedDraftData = h.versionUpdate.mock.calls[0][0].data
      .draftData as Prisma.JsonValue;
    const readBackForm = readSimpleForm({
      contract: {
        name: "专项技术咨询合同",
        code: "HT-2026-001",
        temporaryCode: null,
        companyEntityName: "我方公司",
        companyEntityId: "co-1",
        counterparty: "咨询公司甲",
        contractTypeKey: "other"
      },
      version: {
        draftData: updatedDraftData,
        amountCents: 10000000n,
        amountYuan: new Prisma.Decimal("100000.0000"),
        invoiceType: "vat_special",
        defaultTaxRatePercent: new Prisma.Decimal("6"),
        changeType: "original",
        signingSubjectType: "our_company",
        amountLimitType: "capped",
        settlementMode: "settlement_required"
      },
      parties: []
    });
    expect(readBackForm.contractTypeKey).toBe("other");
  });

  it("blocks super_admin, non-global-director, and inactive users with ForbiddenException before hashing password", async () => {
    for (const opts of [
      { isSuperAdmin: true, isGlobalDirector: true },
      { isSuperAdmin: false, isGlobalDirector: false },
      { isSuperAdmin: false, isGlobalDirector: true, actorActive: false }
    ]) {
      const h = createHarness(opts);
      await expect(
        h.service.correctType("version-1", "actor-x", {
          targetContractTypeKey: "general_direct_payment",
          reason: "测试越权拦截",
          confirmationPassword: "pw"
        })
      ).rejects.toThrow(ForbiddenException);
      expect(h.auth.preparePasswordConfirmation).not.toHaveBeenCalled();
      expect(h.prisma.$transaction).not.toHaveBeenCalled();
    }
  });

  it("validates reason length (2-500 chars trimmed), targetContractTypeKey, and wrong password", async () => {
    const hShort = createHarness();
    await expect(
      hShort.service.correctType("version-1", "director-1", {
        targetContractTypeKey: "general_direct_payment",
        reason: " a ",
        confirmationPassword: "pw"
      })
    ).rejects.toThrow(BadRequestException);

    const hLong = createHarness();
    await expect(
      hLong.service.correctType("version-1", "director-1", {
        targetContractTypeKey: "general_direct_payment",
        reason: "错".repeat(501),
        confirmationPassword: "pw"
      })
    ).rejects.toThrow(BadRequestException);

    const hBadTarget = createHarness();
    await expect(
      hBadTarget.service.correctType("version-1", "director-1", {
        targetContractTypeKey: "material_purchase" as never,
        reason: "非法目标类型",
        confirmationPassword: "pw"
      })
    ).rejects.toThrow(BadRequestException);

    const hBadPw = createHarness({
      passwordError: new BadRequestException("当前密码不正确，请重新输入")
    });
    await expect(
      hBadPw.service.correctType("version-1", "director-1", {
        targetContractTypeKey: "general_direct_payment",
        reason: "密码错误场景",
        confirmationPassword: "wrong-password"
      })
    ).rejects.toThrow("当前密码不正确");
    expect(hBadPw.contractUpdate).not.toHaveBeenCalled();
  });

  it("rejects missing version with NotFoundException and structural disqualifiers / no-op with ConflictException", async () => {
    const hMissing = createHarness({ version: null });
    await expect(
      hMissing.service.correctType("missing-v", "director-1", {
        targetContractTypeKey: "general_direct_payment",
        reason: "缺失版本测试",
        confirmationPassword: "pw"
      })
    ).rejects.toThrow(NotFoundException);

    const structuralCases: Array<[string, Parameters<typeof createHarness>[0], "other" | "general_direct_payment"]> = [
      ["voided contract", { contract: buildContract({ voidedAt: new Date() }) }, "general_direct_payment"],
      ["historical_takeover contract", { contract: buildContract({ source: "historical_takeover" }) }, "general_direct_payment"],
      ["draft version", { version: buildVersion({ status: "draft", effectiveAt: null }) }, "general_direct_payment"],
      ["versionNo=2", { version: buildVersion({ versionNo: 2 }) }, "general_direct_payment"],
      ["changeType=change", { version: buildVersion({ changeType: "change" }) }, "general_direct_payment"],
      ["numericProtocolVersion=1", { version: buildVersion({ numericProtocolVersion: 1 }) }, "general_direct_payment"],
      ["affiliate signingSubjectType", { version: buildVersion({ signingSubjectType: "affiliate" }) }, "general_direct_payment"],
      ["upward draft", { version: buildVersion({ draftData: { historicalTakeover: true, relationship: "upward" } }) }, "general_direct_payment"],
      ["upward contractBasics draft", { version: buildVersion({ draftData: { contractBasics: { relationship: "upward" } } }) }, "general_direct_payment"],
      ["directSigningInput draft", { version: buildVersion({ draftData: { directSigningInput: { source: "direct_signed" } } }) }, "general_direct_payment"],
      ["material_purchase contract", { contract: buildContract({ contractTypeKey: "material_purchase" }) }, "general_direct_payment"],
      ["already target type", {}, "other"],
      ["inactive project", { projectActive: false }, "general_direct_payment"],
      ["missing payment terms for direct_payment", { terms: null }, "general_direct_payment"],
      ["blank payment terms originalText for direct_payment", { terms: { id: "t1", originalText: "   " } }, "general_direct_payment"],
      ["payment terms with stages for direct_payment", { termsStageCount: 2 }, "general_direct_payment"]
    ];

    for (const [label, opts, target] of structuralCases) {
      const h = createHarness(opts);
      await expect(
        h.service.correctType("version-1", "director-1", {
          targetContractTypeKey: target,
          reason: `守卫校验：${label}`,
          confirmationPassword: "pw"
        })
      ).rejects.toThrow(ConflictException);
      expect(h.contractUpdate).not.toHaveBeenCalled();
    }
  });

  it.each([
    ["multiple contract versions", { contractVersion: 2 }],
    ["settlement exists", { settlement: 1 }],
    ["settlement draft exists", { settlementDraft: 1 }],
    ["signed settlement exists", { signedContractSettlement: 1 }],
    ["payment request exists", { paymentRequest: 1 }],
    ["payment plan item exists", { paymentPlanItem: 1 }],
    ["signed change exists", { contractSignedChange: 1 }],
    ["work completion exists", { contractWorkCompletion: 1 }],
    ["takeover exists", { contractTakeover: 1 }],
    ["economic review exists", { contractEconomicReview: 1 }],
    ["temporary advance conversion exists", { temporaryContractAdvanceContractConversion: 1 }],
    ["contract proxy execution exists", { contractProxyExecution: 1 }],
    ["legacy project proxy payment exists", { projectProxyPayment: 1 }]
  ] as const)("blocks correction when downstream activity exists: %s", async (label, counts) => {
    const h = createHarness({ counts });
    await expect(
      h.service.correctType("version-1", "director-1", {
        targetContractTypeKey: "general_direct_payment",
        reason: `下游非零拦截：${label}`,
        confirmationPassword: "pw"
      })
    ).rejects.toThrow(ConflictException);
    expect(h.contractUpdate).not.toHaveBeenCalled();
  });

  it("translates PG 23514 / P0001 / P2034 trigger errors to user-friendly Chinese ConflictException", async () => {
    const hEnterprise = createHarness();
    hEnterprise.versionUpdate.mockRejectedValueOnce(
      new Prisma.PrismaClientUnknownRequestError(
        'PostgresError { code: "23514", message: "正式经营事实引用的施工企业已失效，请刷新后重试", severity: "ERROR" }',
        { clientVersion: "5.22.0" }
      )
    );
    await expect(
      hEnterprise.service.correctType("version-1", "director-1", {
        targetContractTypeKey: "general_direct_payment",
        reason: "触发器异常转换测试",
        confirmationPassword: "pw"
      })
    ).rejects.toThrow("施工企业档案已变更");

    const hP0001 = createHarness();
    hP0001.versionUpdate.mockRejectedValueOnce(
      Object.assign(new Error("trigger error"), { code: "P0001" })
    );
    await expect(
      hP0001.service.correctType("version-1", "director-1", {
        targetContractTypeKey: "general_direct_payment",
        reason: "P0001 异常转换测试",
        confirmationPassword: "pw"
      })
    ).rejects.toThrow(ConflictException);

    const hP2034 = createHarness();
    hP2034.prisma.$transaction.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("serialization conflict", {
        code: "P2034",
        clientVersion: "5.22.0"
      })
    );
    await expect(
      hP2034.service.correctType("version-1", "director-1", {
        targetContractTypeKey: "general_direct_payment",
        reason: "P2034 并发冲突测试",
        confirmationPassword: "pw"
      })
    ).rejects.toThrow(ConflictException);
  });

  it("evaluateEffectiveTypeCorrectionContext returns null for non-directors/super_admin/non-applicable and exact context for global contract_director", async () => {
    const hDirector = createHarness();
    const okCtx = await evaluateEffectiveTypeCorrectionContext(hDirector.prisma as never, {
      actorUserId: "director-1",
      contract: buildContract(),
      version: buildVersion(),
      projectIsActive: true
    });
    expect(okCtx).toEqual({
      canCorrect: true,
      currentContractTypeKey: "other",
      targetContractTypeKey: "general_direct_payment",
      currentSettlementMode: "settlement_required",
      targetSettlementMode: "direct_payment",
      blockedReason: null
    });

    const hBlocked = createHarness({ counts: { paymentRequest: 1 } });
    const blockedCtx = await evaluateEffectiveTypeCorrectionContext(hBlocked.prisma as never, {
      actorUserId: "director-1",
      contract: buildContract(),
      version: buildVersion(),
      projectIsActive: true
    });
    expect(blockedCtx).toEqual({
      canCorrect: false,
      currentContractTypeKey: "other",
      targetContractTypeKey: "general_direct_payment",
      currentSettlementMode: "settlement_required",
      targetSettlementMode: "direct_payment",
      blockedReason: "该合同已有付款申请记录，不可执行类型纠偏"
    });

    const hSuperAdmin = createHarness({ isSuperAdmin: true, isGlobalDirector: true });
    expect(
      await evaluateEffectiveTypeCorrectionContext(hSuperAdmin.prisma as never, {
        actorUserId: "sa-1",
        contract: buildContract(),
        version: buildVersion(),
        projectIsActive: true
      })
    ).toBeNull();

    const hStandardType = createHarness();
    expect(
      await evaluateEffectiveTypeCorrectionContext(hStandardType.prisma as never, {
        actorUserId: "director-1",
        contract: buildContract({ contractTypeKey: "material_purchase" }),
        version: buildVersion(),
        projectIsActive: true
      })
    ).toBeNull();
  });
});
