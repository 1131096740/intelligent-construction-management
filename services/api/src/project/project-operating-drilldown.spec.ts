import { mergeContractDrilldown } from "./project-operating-drilldown";

describe("OPS-14 总览按合同钻取", () => {
  it("按合同分列已结算、已付、未付，审批中与已批待付只作构成不叠加", () => {
    const rows = mergeContractDrilldown({
      projectionRows: [
        {
          contractKey: "contract-a",
          settledCents: "10000",
          paidCents: "4000",
          unpaidCents: "6000"
        },
        {
          contractKey: "contract-b",
          settledCents: "5000",
          paidCents: "5000",
          unpaidCents: "0"
        }
      ],
      contracts: [
        { id: "contract-a", code: "HT-A", name: "甲合同" },
        { id: "contract-b", code: "HT-B", name: "乙合同" }
      ],
      affiliateContracts: [],
      companyContracts: [],
      paymentRequests: [
        {
          contractId: "contract-a",
          status: "approval_pending",
          requestedAmountCents: 2000n,
          approvedAmountCents: null,
          paidAmountCents: 0n
        },
        {
          contractId: "contract-a",
          status: "partially_paid",
          requestedAmountCents: 3000n,
          approvedAmountCents: 3000n,
          paidAmountCents: 1000n
        }
      ]
    });
    expect(rows.find((row) => row.contractKey === "contract-a")).toEqual({
      contractKey: "contract-a",
      contractCode: "HT-A",
      contractName: "甲合同",
      contractKindLabel: "下游合同",
      settledCents: "10000",
      paidCents: "4000",
      unpaidCents: "6000",
      approvalPendingRequestCents: "2000",
      approvedPendingPaymentCents: "2000"
    });
    expect(rows.find((row) => row.contractKey === "contract-b")).toEqual(
      expect.objectContaining({
        unpaidCents: "0",
        approvalPendingRequestCents: "0",
        approvedPendingPaymentCents: "0"
      })
    );
  });

  it("不同合同的预付/欠款不互相抵扣，只按本合同计算", () => {
    const rows = mergeContractDrilldown({
      projectionRows: [
        { contractKey: "a", settledCents: "0", paidCents: "1000", unpaidCents: "0" },
        { contractKey: "b", settledCents: "1000", paidCents: "0", unpaidCents: "1000" }
      ],
      contracts: [
        { id: "a", code: "A", name: "预付合同" },
        { id: "b", code: "B", name: "欠款合同" }
      ],
      affiliateContracts: [],
      companyContracts: [],
      paymentRequests: []
    });
    expect(rows.find((row) => row.contractKey === "a")?.unpaidCents).toBe("0");
    expect(rows.find((row) => row.contractKey === "b")?.unpaidCents).toBe("1000");
  });
});

describe("#668 全量在履约合同钻取 (includeAllEffectiveContracts: true)", () => {
  it("包含零结算零付款的生效合同并排除未生效草稿，同时合并补充协议增减额与无固定总价口径", () => {
    const rows = mergeContractDrilldown({
      includeAllEffectiveContracts: true,
      projectId: "proj-1",
      projectionRows: [],
      contracts: [
        {
          id: "c-inside-v2",
          code: "HT-001",
          name: "表内主材采购合同",
          counterparty: "甲材料供应商",
          source: "system",
          contractTypeKey: "material_purchase",
          effectiveVersion: {
            signingSubjectType: "our_company",
            amountLimitType: "capped",
            numericProtocolVersion: 2,
            amountCents: 0n,
            amountYuan: { toFixed: () => "125000.5000", toString: () => "125000.5" },
            signedChangeDeltaUnits: 50000n // +5.0000 元
          }
        },
        {
          id: "c-outside-uncapped",
          code: "HT-002",
          name: "表外机械租赁框架合同",
          counterparty: "乙机械租赁公司",
          source: "historical_takeover",
          contractTypeKey: "equipment_rental",
          effectiveVersion: {
            signingSubjectType: "affiliate",
            amountLimitType: "unlimited",
            numericProtocolVersion: 2,
            amountCents: 0n,
            amountYuan: null
          }
        },
        {
          id: "c-draft-excluded",
          code: "HT-DRAFT",
          name: "未生效草稿合同",
          counterparty: "丙供应商",
          source: "system",
          contractTypeKey: "material_purchase",
          effectiveVersion: null
        }
      ],
      affiliateContracts: [],
      companyContracts: [],
      paymentRequests: []
    });

    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.contractKey === "c-draft-excluded")).toBeUndefined();
    expect(rows[0]).toEqual({
      contractKey: "c-inside-v2",
      contractCode: "HT-001",
      contractName: "表内主材采购合同",
      counterpartyName: "甲材料供应商",
      contractKindLabel: "表内合同",
      contractRelationship: "inside",
      isInternalUpward: false,
      amountNature: "fixed",
      contractAmountYuan: "125005.5000",
      sourceMode: "system",
      settledCents: "0",
      paidCents: "0",
      unpaidCents: "0",
      historicalAdvanceBalanceCents: "0",
      historicalDirectCostCents: "0",
      approvalPendingRequestCents: "0",
      approvedPendingPaymentCents: "0",
      detailPath: "/合同管理/c-inside-v2"
    });
    expect(rows[1]).toEqual({
      contractKey: "c-outside-uncapped",
      contractCode: "HT-002",
      contractName: "表外机械租赁框架合同",
      counterpartyName: "乙机械租赁公司",
      contractKindLabel: "表外合同",
      contractRelationship: "outside",
      isInternalUpward: false,
      amountNature: "uncapped",
      contractAmountYuan: null,
      sourceMode: "historical_takeover",
      settledCents: "0",
      paidCents: "0",
      unpaidCents: "0",
      historicalAdvanceBalanceCents: "0",
      historicalDirectCostCents: "0",
      approvalPendingRequestCents: "0",
      approvedPendingPaymentCents: "0",
      detailPath: "/合同管理/c-outside-uncapped"
    });
  });

  it("区分结算类历史预付余额与通用类历史期初入成本，不重复计入应付", () => {
    const rows = mergeContractDrilldown({
      includeAllEffectiveContracts: true,
      projectId: "proj-1",
      projectionRows: [
        {
          contractKey: "c-adv-settled",
          settledCents: "10000",
          paidCents: "10000",
          unpaidCents: "0"
        }
      ],
      contracts: [
        {
          id: "c-adv-settled",
          code: "HT-010",
          name: "劳务分包历史接管（含预付余额）",
          counterparty: "甲劳务公司",
          source: "historical_takeover",
          contractTypeKey: "labor_subcontract",
          effectiveVersion: {
            signingSubjectType: "our_company",
            amountLimitType: "capped",
            numericProtocolVersion: 1,
            amountCents: 50000n,
            amountYuan: null
          },
          confirmedTakeover: {
            historicalSettledCents: 10000n,
            historicalPaidCents: 10000n,
            historicalAdvancePaidCents: 5000n,
            advanceBalanceCents: 3000n
          }
        },
        {
          id: "c-adv-only",
          code: "HT-011",
          name: "材料采购零结算纯预付",
          counterparty: "乙材料公司",
          source: "historical_takeover",
          contractTypeKey: "material_purchase",
          effectiveVersion: {
            signingSubjectType: "affiliate",
            amountLimitType: "capped",
            numericProtocolVersion: 1,
            amountCents: 20000n,
            amountYuan: null
          },
          confirmedTakeover: {
            historicalSettledCents: 0n,
            historicalPaidCents: 0n,
            historicalAdvancePaidCents: 4000n,
            advanceBalanceCents: 4000n
          }
        },
        {
          id: "c-generic-cost",
          code: "HT-012",
          name: "设计咨询通用历史合同",
          counterparty: "丙设计院",
          source: "historical_takeover",
          contractTypeKey: "generic",
          effectiveVersion: {
            signingSubjectType: "our_company",
            amountLimitType: "capped",
            numericProtocolVersion: 2,
            amountCents: 30000n,
            amountYuan: "300.0000"
          },
          confirmedTakeover: {
            historicalSettledCents: 0n,
            historicalPaidCents: 8000n,
            historicalAdvancePaidCents: 2000n
          }
        }
      ],
      affiliateContracts: [],
      companyContracts: [],
      paymentRequests: []
    });

    expect(rows.find((r) => r.contractKey === "c-adv-settled")).toMatchObject({
      contractKindLabel: "表内合同",
      settledCents: "10000",
      paidCents: "15000",
      unpaidCents: "0",
      historicalAdvanceBalanceCents: "3000",
      historicalDirectCostCents: "0"
    });
    expect(rows.find((r) => r.contractKey === "c-adv-only")).toMatchObject({
      contractKindLabel: "表外合同",
      settledCents: "0",
      paidCents: "4000",
      unpaidCents: "0",
      historicalAdvanceBalanceCents: "4000",
      historicalDirectCostCents: "0"
    });
    expect(rows.find((r) => r.contractKey === "c-generic-cost")).toMatchObject({
      contractKindLabel: "表内合同",
      settledCents: "0",
      paidCents: "10000",
      unpaidCents: "0",
      historicalAdvanceBalanceCents: "0",
      historicalDirectCostCents: "10000"
    });
  });

  it("对上合同单独标记并排在所有下游合同之后，同时正确聚合表外补录增减与付款申请", () => {
    const rows = mergeContractDrilldown({
      includeAllEffectiveContracts: true,
      projectId: "proj-1",
      projectionRows: [
        {
          contractKey: "aff-ledger-1",
          settledCents: "20000",
          paidCents: "5000",
          unpaidCents: "15000"
        }
      ],
      contracts: [
        {
          id: "c-upward-contract",
          code: "AA-001",
          name: "对上内部施工协议",
          counterparty: "我方参与公司",
          source: "historical_takeover",
          contractTypeKey: "professional_subcontract",
          effectiveVersion: {
            signingSubjectType: "upward",
            amountLimitType: "capped",
            numericProtocolVersion: 2,
            amountCents: 0n,
            amountYuan: "500000.0000"
          },
          confirmedTakeover: {
            historicalSettledCents: 100000n,
            historicalPaidCents: 60000n,
            historicalAdvancePaidCents: 0n
          },
          extraUpwardSettledCents: 20000n
        },
        {
          id: "c-downstream-z",
          code: "ZZ-999",
          name: "下游压轴合同",
          counterparty: "丁供应商",
          source: "system",
          contractTypeKey: "material_purchase",
          effectiveVersion: {
            signingSubjectType: "our_company",
            amountLimitType: "capped",
            numericProtocolVersion: 1,
            amountCents: 10000n,
            amountYuan: null
          }
        }
      ],
      affiliateContracts: [
        {
          ledgerId: "aff-ledger-1",
          entryKind: "adjustment",
          externalContractReference: "表外调整说明",
          counterpartyName: "外部劳务队",
          amountCents: 2000n,
          effectDirection: "decrease"
        },
        {
          ledgerId: "aff-ledger-1",
          entryKind: "original",
          externalContractReference: "表外主合同-01",
          counterpartyName: "外部劳务队（原）",
          amountCents: 30000n,
          effectDirection: "increase",
          sourceMode: "post_sign_record"
        }
      ],
      companyContracts: [
        {
          id: "cc-upward-1",
          contractReference: "DS-002",
          contractName: "施工企业对上补录合同",
          companyEntityNameSnapshot: "我方二公司",
          amountCents: 800000n,
          upwardSettledCents: 400000n,
          upwardReceivedCents: 150000n
        }
      ],
      paymentRequests: [
        {
          contractId: null,
          affiliateContractLedgerId: "aff-ledger-1",
          status: "approval_pending",
          requestedAmountCents: 3000n,
          approvedAmountCents: null,
          paidAmountCents: 0n
        }
      ]
    });

    // 下游（含表外补录）排在对上之前
    expect(rows.map((r) => r.contractKey)).toEqual([
      "aff-ledger-1",
      "c-downstream-z",
      "c-upward-contract",
      "cc-upward-1"
    ]);
    expect(rows[0]).toMatchObject({
      contractKey: "aff-ledger-1",
      contractName: "表外主合同-01",
      counterpartyName: "外部劳务队（原）",
      contractKindLabel: "表外合同",
      contractRelationship: "outside",
      isInternalUpward: false,
      amountNature: "fixed",
      contractAmountYuan: "280.0000",
      sourceMode: "post_sign_record",
      settledCents: "20000",
      paidCents: "5000",
      unpaidCents: "15000",
      approvalPendingRequestCents: "3000",
      detailPath: "/合同工作台/已签补录?type=outside&projectId=proj-1"
    });
    expect(rows[2]).toMatchObject({
      contractKey: "c-upward-contract",
      contractKindLabel: "对上合同",
      contractRelationship: "upward",
      isInternalUpward: true,
      contractAmountYuan: "500000.0000",
      settledCents: "120000",
      paidCents: "60000",
      unpaidCents: "60000",
      historicalAdvanceBalanceCents: "0",
      historicalDirectCostCents: "0"
    });
    expect(rows[3]).toMatchObject({
      contractKey: "cc-upward-1",
      contractCode: "DS-002",
      contractKindLabel: "对上合同",
      contractRelationship: "upward",
      isInternalUpward: true,
      contractAmountYuan: "8000.0000",
      settledCents: "400000",
      paidCents: "150000",
      unpaidCents: "250000",
      detailPath: "/合同工作台/已签补录?type=upward&projectId=proj-1"
    });
  });

  it("生产合规旧对上历史接管（isHistoricalUpward: true 且 signingSubjectType 非 upward）仍识别为对上合同并排在下游之后", () => {
    const rows = mergeContractDrilldown({
      includeAllEffectiveContracts: true,
      projectId: "proj-1",
      projectionRows: [],
      contracts: [
        {
          id: "c-legacy-upward",
          code: "AA-UPWARD",
          name: "旧对上历史接管合同",
          counterparty: "施工企业甲",
          source: "historical_takeover",
          contractTypeKey: "professional_subcontract",
          effectiveVersion: {
            signingSubjectType: "our_company",
            isHistoricalUpward: true,
            amountLimitType: "capped",
            numericProtocolVersion: 1,
            amountCents: 300000n,
            amountYuan: null
          },
          confirmedTakeover: {
            historicalSettledCents: 120000n,
            historicalPaidCents: 50000n,
            historicalAdvancePaidCents: 0n
          },
          extraUpwardSettledCents: 30000n
        },
        {
          id: "c-downstream",
          code: "ZZ-DOWN",
          name: "表内下游合同",
          counterparty: "供应商乙",
          source: "system",
          contractTypeKey: "material_purchase",
          effectiveVersion: {
            signingSubjectType: "our_company",
            isHistoricalUpward: false,
            amountLimitType: "capped",
            numericProtocolVersion: 1,
            amountCents: 100000n,
            amountYuan: null
          }
        }
      ],
      affiliateContracts: [],
      companyContracts: [],
      paymentRequests: []
    });

    expect(rows.map((r) => r.contractKey)).toEqual(["c-downstream", "c-legacy-upward"]);
    expect(rows[1]).toMatchObject({
      contractKey: "c-legacy-upward",
      contractKindLabel: "对上合同",
      contractRelationship: "upward",
      isInternalUpward: true,
      contractAmountYuan: "3000.0000",
      settledCents: "150000",
      paidCents: "50000",
      unpaidCents: "100000",
      historicalAdvanceBalanceCents: "0",
      historicalDirectCostCents: "0"
    });
  });

  it("对上合同计入 extraUpwardReceivedCents 到已付并准确扣减未付，不与历史期初重复累加", () => {
    const rows = mergeContractDrilldown({
      includeAllEffectiveContracts: true,
      projectId: "proj-1",
      projectionRows: [],
      contracts: [
        {
          id: "c-hist-upward",
          code: "HT-UP-001",
          name: "历史接管砂石对上合同",
          counterparty: "施工企业甲",
          source: "historical_takeover",
          contractTypeKey: "material_purchase",
          effectiveVersion: {
            signingSubjectType: "our_company",
            isHistoricalUpward: true,
            amountLimitType: "capped",
            numericProtocolVersion: 1,
            amountCents: 300000n,
            amountYuan: null
          },
          confirmedTakeover: {
            historicalSettledCents: 120000n,
            historicalPaidCents: 40000n,
            historicalAdvancePaidCents: 10000n
          },
          extraUpwardSettledCents: 30000n,
          extraUpwardReceivedCents: 25000n
        }
      ],
      affiliateContracts: [],
      companyContracts: [],
      paymentRequests: []
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      contractKey: "c-hist-upward",
      isInternalUpward: true,
      settledCents: "150000",
      paidCents: "75000",
      unpaidCents: "75000"
    });
  });

  it("通用类 NONE 级接管不双倍计算已付，结算类叠加净预付和历史代付后同步重算未付（settled - paid === unpaid）", () => {
    const rows = mergeContractDrilldown({
      includeAllEffectiveContracts: true,
      projectId: "proj-1",
      projectionRows: [
        {
          contractKey: "c-settlement-net",
          settledCents: "20000",
          paidCents: "8000",
          unpaidCents: "12000"
        }
      ],
      contracts: [
        {
          id: "c-generic-none",
          code: "HT-GEN-NONE",
          name: "通用类无等级历史合同",
          counterparty: "设计单位",
          source: "historical_takeover",
          contractTypeKey: "general_direct_payment",
          effectiveVersion: {
            signingSubjectType: "our_company",
            settlementMode: "direct_payment",
            amountLimitType: "capped",
            numericProtocolVersion: 2,
            amountCents: 30000n,
            amountYuan: "300.0000"
          },
          confirmedTakeover: {
            takeoverLevel: "NONE",
            historicalSettledCents: 0n,
            historicalPaidCents: 10000n,
            historicalAdvancePaidCents: 10000n,
            historicalProxyPaidCents: 500n
          }
        },
        {
          id: "c-settlement-net",
          code: "HT-SET-NET",
          name: "结算类含预付扣回与历史代付",
          counterparty: "施工分包",
          source: "historical_takeover",
          contractTypeKey: "labor_subcontract",
          effectiveVersion: {
            signingSubjectType: "our_company",
            settlementMode: "settlement_required",
            amountLimitType: "capped",
            numericProtocolVersion: 2,
            amountCents: 50000n,
            amountYuan: "500.0000"
          },
          confirmedTakeover: {
            takeoverLevel: "A",
            historicalSettledCents: 10000n,
            historicalPaidCents: 8000n,
            historicalAdvancePaidCents: 5000n,
            historicalAdvanceDeductedCents: 2000n,
            historicalProxyPaidCents: 1500n,
            advanceBalanceCents: 3000n
          }
        }
      ],
      affiliateContracts: [],
      companyContracts: [],
      paymentRequests: []
    });

    // 通用类 NONE 级：historicalPaidCents(10000) 已含 historicalAdvancePaidCents(10000)，只加历史代付(500) = 10500
    expect(rows.find((r) => r.contractKey === "c-generic-none")).toMatchObject({
      paidCents: "10500",
      historicalDirectCostCents: "10500",
      unpaidCents: "0"
    });

    // 结算类：projection.paidCents(8000) + netAdvance(5000 - 2000 = 3000) + historicalProxyPaid(1500) = 12500
    // 同屏 unpaidCents 同步重算 = 20000 - 12500 = 7500
    expect(rows.find((r) => r.contractKey === "c-settlement-net")).toMatchObject({
      settledCents: "20000",
      paidCents: "12500",
      unpaidCents: "7500"
    });
  });

  it("透出 signingParty 给表内、表外及对上合同钻取行以支持双相对方展示", () => {
    const rows = mergeContractDrilldown({
      includeAllEffectiveContracts: true,
      projectId: "proj-1",
      projectionRows: [],
      contracts: [
        {
          id: "c-inside",
          code: "HT-IN-1",
          name: "表内钢筋合同",
          companyEntityName: "云南建工总公司",
          counterparty: "华南钢材有限公司",
          source: "system",
          contractTypeKey: "material_purchase",
          effectiveVersion: {
            signingSubjectType: "our_company",
            companyEntityNameSnapshot: "云南建工总公司",
            amountLimitType: "capped",
            numericProtocolVersion: 2,
            amountCents: 100000n,
            amountYuan: "1000.0000"
          }
        }
      ],
      affiliateContracts: [
        {
          ledgerId: "aff-1",
          entryKind: "original",
          externalContractReference: "BW-01",
          affiliateNameSnapshot: "合作施工企业甲",
          counterpartyName: "表外分包商乙",
          amountNature: "fixed",
          amountCents: 50000n,
          effectDirection: "increase",
          sourceMode: "post_sign_record"
        }
      ],
      companyContracts: [
        {
          id: "up-1",
          contractReference: "DS-01",
          contractName: "对上分包协议",
          affiliateNameSnapshot: "合作施工企业甲",
          companyEntityNameSnapshot: "云南建工总公司",
          amountNature: "fixed",
          amountCents: 200000n,
          sourceMode: "post_sign_record"
        }
      ],
      paymentRequests: []
    });

    expect(rows.find((r) => r.contractKey === "c-inside")).toMatchObject({
      signingParty: "云南建工总公司",
      counterpartyName: "华南钢材有限公司"
    });
    expect(rows.find((r) => r.contractKey === "aff-1")).toMatchObject({
      signingParty: "合作施工企业甲",
      counterpartyName: "表外分包商乙"
    });
    expect(rows.find((r) => r.contractKey === "up-1")).toMatchObject({
      signingParty: "合作施工企业甲",
      counterpartyName: "云南建工总公司"
    });
  });

  it("P1-A (#1009): 短结清/余款作废及短结后退款的付款申请不虚增合同钻取的已批待付金额", () => {
    const rows = mergeContractDrilldown({
      includeAllEffectiveContracts: true,
      projectId: "proj-1",
      projectionRows: [
        { contractKey: "c-1", settledCents: "500000", paidCents: "100000", unpaidCents: "400000" }
      ],
      contracts: [
        {
          id: "c-1",
          code: "HT-1009",
          name: "测试合同",
          counterparty: "测试供应商",
          effectiveVersion: {
            signingSubjectType: "our_company",
            companyEntityNameSnapshot: "我方公司",
            amountLimitType: "capped",
            numericProtocolVersion: 2,
            amountCents: 500000n,
            amountYuan: "5000.0000"
          }
        }
      ],
      affiliateContracts: [],
      companyContracts: [],
      paymentRequests: [
        // 正常部分实付单：100k - 40k = 60k 待付
        {
          contractId: "c-1",
          status: "partially_paid",
          requestedAmountCents: 100_000n,
          approvedAmountCents: 100_000n,
          paidAmountCents: 40_000n,
          remainingWithdrawnCents: null,
          remainingVoidedAt: null
        },
        // 余款撤回单（短结清后再发生 10k 退款，paid 从 60k 降到 50k，仍不得重计待付）
        {
          contractId: "c-1",
          status: "partially_paid",
          requestedAmountCents: 100_000n,
          approvedAmountCents: 100_000n,
          paidAmountCents: 50_000n,
          remainingWithdrawnCents: 40_000n,
          remainingVoidedAt: null
        },
        // 整单作废未付单
        {
          contractId: "c-1",
          status: "approved_pending_payment",
          requestedAmountCents: 80_000n,
          approvedAmountCents: 80_000n,
          paidAmountCents: 0n,
          remainingWithdrawnCents: 80_000n,
          remainingVoidedAt: new Date("2026-12-25T00:00:00.000Z")
        },
        // 审批中重提新单
        {
          contractId: "c-1",
          status: "in_approval",
          requestedAmountCents: 30_000n,
          approvedAmountCents: null,
          paidAmountCents: 0n,
          remainingWithdrawnCents: null,
          remainingVoidedAt: null
        }
      ]
    });

    expect(rows[0]).toMatchObject({
      contractKey: "c-1",
      approvalPendingRequestCents: "30000",
      approvedPendingPaymentCents: "60000"
    });
  });
});
