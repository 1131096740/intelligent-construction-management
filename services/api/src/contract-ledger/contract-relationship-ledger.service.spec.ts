import { ContractRelationshipLedgerService } from "./contract-relationship-ledger.service";
import { contractClassifications } from "./contract-classification-read";
import { addContractRelationshipSummaries } from "./contract-relationship-summary";
const date = new Date("2026-10-19T00:00:00.000Z");
function harness() {
  const tx = {upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},settlementArchiveFile:{findMany:jest.fn().mockResolvedValue([])},upwardContractAmountRevision:{findMany:jest.fn().mockResolvedValue([])}, contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) }, contractEconomicReview: { findMany: jest.fn().mockResolvedValue([]) },
    project: { findMany: jest.fn().mockResolvedValue([{ id: "p", name: "项目一" }]) },
    contract: { findMany: jest.fn().mockResolvedValue([{ id: "c", projectId: "p", code: "HT1", name: "材料合同", counterparty: "供应商" }]) },
    contractVersion: { findMany: jest.fn().mockResolvedValue([
      { id: "v2", contractId: "c", versionNo: 2, effectiveAt: date, signingSubjectType: "our_company", companyEntityIdSnapshot: "company", companyEntityVersionId: "cv", companyEntityNameSnapshot: "我方甲", amountCents: 500000000n, amountLimitType: "capped" },
      { id: "v1", contractId: "c", versionNo: 1, effectiveAt: date, signingSubjectType: "our_company", companyEntityIdSnapshot: "company", companyEntityVersionId: "cv", amountCents: 400000000n, amountLimitType: "capped" }
    ]) },
    projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([{ id: "e", ledgerId: "e", projectId: "p", entryKind: "original", amountCents: 200000000n, effectDirection: "increase", externalContractReference: "EXT1", counterpartyName: "班组", affiliateNameSnapshot: "施工企业", signedAt: date }]) },
    projectAffiliateCompanyContract: { findMany: jest.fn().mockResolvedValue([{ id: "u", projectId: "p", amountCents: 800000000n, contractReference: "UP1", contractName: "对上合同", affiliateNameSnapshot: "施工企业", companyEntityId: "company", companyEntityNameSnapshot: "我方甲", signedAt: date }]) },
    projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
    projectOwnerContract: { findMany: jest.fn().mockResolvedValue([]) },
    settlement: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn((sql: TemplateStringsArray | { strings?: readonly string[]; sql?: string }): Promise<unknown[]> => {
      const raw = sql as { strings?: readonly string[]; sql?: string };
      const text = Array.isArray(sql) ? sql.join("") : (raw?.strings?.join("") ?? raw?.sql ?? "");
      if (text.includes("pg_current_xact_id")) {
        return Promise.resolve([{ database: "local", role: "application", xid: "1", backend: "2", expires: "1234567890" }]);
      }
      if (text.includes("ApprovalInstance")) {
        return Promise.resolve([]);
      }
      return Promise.resolve([{ rows: [] }]);
    }),
    projectUpstreamSettlement: { findMany: jest.fn().mockResolvedValue([]) },
    paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
    paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
    projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
    operatingFact: { findMany: jest.fn().mockResolvedValue([]) },
    projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
    contractTakeover: { findMany: jest.fn().mockResolvedValue([]) },
    contractTakeoverHistoricalPayment: { findMany: jest.fn().mockResolvedValue([]) },
    projectUpstreamFundFact: { findMany: jest.fn().mockResolvedValue([]) }
  };
  const visibility = { visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(["p"]), effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(new Map([["p", ["contract_staff"]]])) };
  const prisma = { $transaction: jest.fn((run: (t: typeof tx) => unknown) => run(tx)) };
  return { tx, visibility, service: new ContractRelationshipLedgerService(prisma as never, visibility as never) };
}
describe("跨页面统一签约关系台账", () => {
  const originalKey = process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY;
  beforeEach(() => { process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY = "a".repeat(64); });
  afterAll(() => {
    if (originalKey === undefined) delete process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY;
    else process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY = originalKey;
  });
  it("有效版本只计一次，表内500、表外200、对上800分别列示", async () => {
    const { service } = harness(); const result = await service.list("actor");
    expect(result.rows).toHaveLength(3);
    expect(result.totals.map((t) => [t.relationship, t.knownAmountCents])).toEqual([["inside", "500000000"], ["outside", "200000000"], ["upward", "800000000"]]);
    expect(result).not.toHaveProperty("grandTotal");
  });
  it("分类筛选后明细和汇总同范围", async () => {
    const { service } = harness(); const result = await service.list("actor", { relationship: "upward" });
    expect(result.rows.map((r) => r.relationship)).toEqual(["upward"]);
    expect(result.totals).toHaveLength(1);
  });
  it("未知金额保留条目并说明缺口，不伪造零金额", async () => {
    const { service, tx } = harness(); const entries = await tx.projectAffiliateCompanyContract.findMany(); entries[0].amountCents = null;
    const result = await service.list("actor", { relationship: "upward" });
    expect(result.rows[0]?.amountCents).toBeNull(); expect(result.totals[0]?.unknownAmountCount).toBe(1);
  });
  it("跨项目/摘要岗位无法读取金额", async () => {
    const { service, visibility, tx } = harness();
    await expect(service.list("actor", { projectId: "other" })).rejects.toThrow("无权");
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([["p", ["employee"]]]));
    await expect(service.list("actor", { projectId: "p" })).rejects.toThrow("摘要");
    expect(tx.contract.findMany).not.toHaveBeenCalled();
  });
  it("不把旧对上双重登记混入下游承诺", async () => {
    const { service, tx } = harness(); tx.projectAffiliateSettlementFact.findMany.mockResolvedValue([{ contractLedgerId: "e" }]);
    const result = await service.list("actor");
    expect(result.rows.find((r) => r.id === "e")?.relationship).toBe("unclassified");
    expect(result.totals.some((t) => t.relationship === "outside")).toBe(false);
  });
  it("结算同时列示业主收入、我方成本与对上往来，金额分组不相加", async () => {
    const { service, tx } = harness();
    tx.settlement.findMany.mockResolvedValue([{ id: "s1", contractId: "c", contractVersionId: "v2", code: "JS1", amountCents: 400000000n, updatedAt: date,createdAt:date }]);
    tx.projectAffiliateSettlementFact.findMany.mockImplementation(async (query) => query.select ? [] : [{ id: "s2", projectId: "p", contractLedgerId: "u", affiliateCompanyContractId: "u", periodLabel: "对上结算", affiliateNameSnapshot: "施工企业", counterpartyName: "我方甲", amountCents: 600000000n, effectDirection: "increase", settledAt: date }]);
    tx.projectUpstreamSettlement.findMany.mockResolvedValue([{ id: "os", projectId: "p", periodLabel: "业主结算", approvingPartyName: "业主", approvedAmountCents: 900000000n, settledAt: date }]);
    const result = await service.list("actor", { section: "settlements" });
    expect(result.totals.map((r) => [r.relationship, r.knownAmountCents])).toEqual([["inside", "400000000"], ["upward", "600000000"], ["owner", "900000000"]]);
    expect(result.rows.find((r) => r.id === "s2")?.accountingEffect).toContain("不计收入或成本");
  });
  it("确认的新结算保留四位精度，明细不舍入且汇总 knownAmountCents 按精确总和对齐不归零", async () => {
    const { service, tx } = harness();
    tx.settlement.findMany.mockResolvedValue([{ id: "legacy", contractId: "c", contractVersionId: "v2", code: "JS1", amountCents: 1000n, createdAt: date }]);
    tx.$queryRaw.mockResolvedValueOnce([{ database: "local", role: "application", xid: "1", backend: "2", expires: "1234567890" }]);
    tx.$queryRaw.mockResolvedValueOnce([{ rows: [{ id: "signed", projectId: "p", contractKind: "downstream", number: "纸质编号", reviewedAt: date.toISOString(),
      confirmedContractSource: {
        relationship: "inside", sourceRecordId: "confirmed-version", sourceVersion: 2, contractTypeKey: "equipment_rental",
        name: "确认时合同名", signingParty: "历史付款主体", counterparty: "历史供应商", companyEntityId: "origin-company",
        payerKind: "participating_company", payerVersionId: "company-version", counterpartyKind: "downstream_counterparty",
        counterpartyVersionId: null, affiliateAssignmentId: null, affiliateBusinessPartyVersionId: null
      }, amountYuan: "-8.0001" }] }]);
    const result = await service.list("actor", { section: "settlements" });
    expect(result.rows.find(r => r.id === "signed")).toMatchObject({ amountYuan: "-8.0001", amountCents: null, reference: "纸质编号", name: "确认时合同名", signingParty: "历史付款主体", counterparty: "历史供应商" });
    expect(result.totals).toEqual([expect.objectContaining({ knownAmountCents: "200", knownAmountYuan: "1.9999", count: 2, unknownAmountCount: 0 })]);
  });
  it("当精确4位元合计恰为整分时同步更新 knownAmountCents，消除同 JSON 34000000 vs 355000.0000 矛盾", async () => {
    const { service, tx } = harness();
    tx.settlement.findMany.mockResolvedValue([
      { id: "js-18", contractId: "c", contractVersionId: "v2", code: "JS-2026-018", amountCents: 32_000_000n, createdAt: date },
      { id: "js-ht2", contractId: "c", contractVersionId: "v2", code: "HT2-JS-001", amountCents: 2_000_000n, createdAt: date }
    ]);
    tx.$queryRaw.mockResolvedValueOnce([{ database: "local", role: "application", xid: "1", backend: "2", expires: "1234567890" }]);
    tx.$queryRaw.mockResolvedValueOnce([{ rows: [
      { id: "signed-1", projectId: "p", contractKind: "downstream", number: "JS-001", reviewedAt: date.toISOString(),
        confirmedContractSource: {
          relationship: "inside", sourceRecordId: "confirmed-version", sourceVersion: 2, contractTypeKey: "material_purchase",
          name: "钢材合同", signingParty: "建工智管", counterparty: "供应商甲", companyEntityId: "origin-company",
          payerKind: "participating_company", payerVersionId: "company-version", counterpartyKind: "downstream_counterparty",
          counterpartyVersionId: null, affiliateAssignmentId: null, affiliateBusinessPartyVersionId: null
        }, amountYuan: "20000.1234" },
      { id: "signed-2", projectId: "p", contractKind: "downstream", number: "JS-002-NEG", reviewedAt: date.toISOString(),
        confirmedContractSource: {
          relationship: "inside", sourceRecordId: "confirmed-version", sourceVersion: 2, contractTypeKey: "material_purchase",
          name: "钢材合同", signingParty: "建工智管", counterparty: "供应商甲", companyEntityId: "origin-company",
          payerKind: "participating_company", payerVersionId: "company-version", counterpartyKind: "downstream_counterparty",
          counterpartyVersionId: null, affiliateAssignmentId: null, affiliateBusinessPartyVersionId: null
        }, amountYuan: "-5000.1234" }
    ] }]);
    const result = await service.list("actor", { section: "settlements" });
    expect(result.totals).toEqual([
      expect.objectContaining({
        relationship: "inside",
        knownAmountCents: "35500000",
        knownAmountYuan: "355000.0000",
        count: 4,
        unknownAmountCount: 0
      })
    ]);
  });
  it("支付分类跟随签约版本；历史实付保留，未找到生效版本的金额进入待确认", async () => {
    const { service, tx, visibility } = harness();
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([["p", ["finance_staff"]]]));
    tx.paymentRequest.findMany.mockResolvedValue([{ id: "pr", contractId: "c", contractVersionId: "v2", code: "FK1" }]);
    tx.paymentExecution.findMany.mockResolvedValue([{ id: "pe", paymentRequestId: "pr", amountCents: 250000000n, paidAt: date, paymentSubjectType: "affiliate" }]);
    tx.contractTakeover.findMany.mockResolvedValue([{ id: "t", contractId: "c", contractVersionId: "old-version" }]);
    tx.contractTakeoverHistoricalPayment.findMany.mockResolvedValue([{ id: "hp", takeoverId: "t", amountCents: 50000000n, paidAt: date, payerName: "历史付款方" }]);
    const result = await service.list("actor", { section: "payments" });
    expect(result.rows.find((r) => r.id === "pe")?.relationship).toBe("inside");
    expect(result.rows.find((r) => r.id === "hp")).toMatchObject({ relationship: "unclassified", amountCents: "50000000", actualPayer: "历史付款方" });
  });
  it("合同岗位不能借收款选项读取资金事实", async () => {
    const { service, tx } = harness();
    await expect(service.list("actor", { section: "receipts" })).rejects.toThrow("无权读取收款");
    expect(tx.projectUpstreamFundFact.findMany).not.toHaveBeenCalled();
  });
  it("旧施工企业付款进入台账；无冻结签约身份的金额保留为待确认，不能凭付款人归类", async () => {
    const { service, tx, visibility } = harness();
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([["p", ["finance_staff"]]]));
    tx.projectProxyPayment.findMany.mockResolvedValue([
      { id: "proxy1", projectId: "p", contractId: "c", paidAt: date, amountCents: 5000n, affiliateNameSnapshot: "施工企业甲", paidTargetName: "班组" },
      { id: "proxy2", projectId: "p", contractId: "c", paidAt: date, amountCents: 3000n, affiliateNameSnapshot: "施工企业甲", paidTargetName: "供应商" }
    ]);
    tx.operatingFact.findMany.mockResolvedValue([{ sourceType: "project_proxy_payment", sourceBusinessId: "proxy1", sourceSnapshot: {
      signingSubjectType: "affiliate", affiliate: { assignmentId: "a", businessPartyVersionId: "av" }
    } }]);
    const result = await service.list("actor", { section: "payments", asOf: "2026-10-19" });
    expect(result.rows.find((r) => r.id === "proxy1")).toMatchObject({ relationship: "outside", amountCents: "5000", actualPayer: "施工企业甲" });
    expect(result.rows.find((r) => r.id === "proxy2")).toMatchObject({ relationship: "unclassified", amountCents: "3000" });
    expect(tx.projectProxyPayment.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { projectId: { in: ["p"] }, OR:[{voidedAt:null},{voidedAt:{gt:new Date("2026-10-19T23:59:59.999+08:00")}}] } }));
  });
  it("超出范围上限拒绝不完整汇总", async () => {
    const { service, tx } = harness(); tx.contract.findMany.mockResolvedValue(Array.from({ length: 10001 }, () => ({ id: "c" })));
    await expect(service.list("actor")).rejects.toThrow("未返回不完整合计");
  });

  it("按基准日叠加已复核补充协议净增减，排除待复核/驳回/基准日后变更并保留四位精度", async () => {
    const { service, tx } = harness();
    (tx as Record<string, unknown>).contractSignedChange = {
      findMany: jest.fn().mockResolvedValue([
        {
          contractId: "c",
          baseVersionId: "v2",
          status: "approved",
          amountDeltaYuan: "100000.0000",
          reviewedAt: new Date("2026-10-18T10:00:00.000Z")
        },
        {
          contractId: "c",
          baseVersionId: "v2",
          status: "approved",
          amountDeltaYuan: "-25000.0000",
          reviewedAt: new Date("2026-10-19T12:00:00.000Z")
        },
        {
          contractId: "c",
          baseVersionId: "v2",
          status: "approved",
          amountDeltaYuan: "50000.0000",
          reviewedAt: new Date("2026-10-20T01:00:00.000Z")
        },
        {
          contractId: "c",
          baseVersionId: "v2",
          status: "pending_review",
          amountDeltaYuan: "99999.0000",
          reviewedAt: null
        },
        {
          contractId: "c",
          baseVersionId: "v2",
          status: "rejected",
          amountDeltaYuan: "-99999.0000",
          reviewedAt: new Date("2026-10-18T12:00:00.000Z")
        },
        {
          contractId: "c",
          baseVersionId: "v2",
          status: "approved",
          amountDeltaYuan: "0.0000",
          reviewedAt: new Date("2026-10-19T08:00:00.000Z")
        }
      ])
    };

    // On 2026-10-19: base 5,000,000 + 100,000 - 25,000 = 5,075,000 yuan (507,500,000 cents); Oct 20 change excluded
    const asOf19 = await service.list("actor", { asOf: "2026-10-19" });
    expect(asOf19.rows.find((r) => r.id === "v2")).toMatchObject({
      documentAmountCents: "500000000",
      amountCents: "507500000"
    });
    expect(asOf19.totals.find((t) => t.relationship === "inside")?.knownAmountCents).toBe("507500000");

    // On 2026-10-20: Oct 20 +50,000 yuan change is now included -> 5,125,000 yuan (512,500,000 cents)
    const asOf20 = await service.list("actor", { asOf: "2026-10-20" });
    expect(asOf20.rows.find((r) => r.id === "v2")?.amountCents).toBe("512500000");

    // Sub-cent 4-decimal delta preserves exact amountYuan without rounding amountCents
    (tx as Record<string, unknown>).contractSignedChange = {
      findMany: jest.fn().mockResolvedValue([
        {
          contractId: "c",
          baseVersionId: "v2",
          status: "approved",
          amountDeltaYuan: "-0.0025",
          reviewedAt: new Date("2026-10-19T08:00:00.000Z")
        }
      ])
    };
    const precise = await service.list("actor", { asOf: "2026-10-19" });
    expect(precise.rows.find((r) => r.id === "v2")).toMatchObject({
      documentAmountCents: "500000000",
      amountCents: null,
      amountYuan: "4999999.9975"
    });
    expect(precise.totals.find((t) => t.relationship === "inside")).toMatchObject({
      knownAmountYuan: "4999999.9975"
    });
  });

  it("skips unrelated contract and affiliate tables when listing the receipts section", async () => {
    const date = new Date("2026-10-18T00:00:00.000Z");
    const tx = {
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p", name: "测试项目" }]) },
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateCompanyContract: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      operatingFact: { findMany: jest.fn().mockResolvedValue([]) },
      upwardReceiptMatch: { findMany: jest.fn().mockResolvedValue([]) },
      projectUpstreamFundFact: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "receipt-1",
            projectId: "p",
            factType: "owner_payment_to_affiliate",
            description: "业主回款",
            affiliateNameSnapshot: "施工企业甲",
            counterpartyName: "业主方",
            companyEntityId: null,
            amountCents: 120000n,
            effectDirection: "increase",
            occurredAt: date
          }
        ])
      }
    };
    const service = new ContractRelationshipLedgerService(
      { $transaction: async <T>(run: (client: unknown) => Promise<T>) => run(tx) } as never,
      {
        visibleProjectIdsInTransaction: async () => ["p"],
        effectiveRoleKeysByProjectInTransaction: async () => new Map([["p", ["finance_director"]]])
      } as never
    );

    const ledger = await service.list("actor", { section: "receipts", asOf: "2026-10-19" });
    expect(ledger.rows).toHaveLength(1);
    expect(ledger.rows[0]?.amountCents).toBe("120000");
    expect(tx.contract.findMany).not.toHaveBeenCalled();
    expect(tx.projectAffiliateContractFact.findMany).not.toHaveBeenCalled();
    expect(tx.projectAffiliateCompanyContract.findMany).not.toHaveBeenCalled();
    expect(tx.projectAffiliateSettlementFact.findMany).not.toHaveBeenCalled();
    expect(tx.contractVersion.findMany).not.toHaveBeenCalled();
  });

  it("supports sourceMode, keyword, date range, and amount sort filtering across all 4 contract categories (#629)", async () => {
    const { service, tx } = harness();
    tx.projectOwnerContract.findMany.mockResolvedValue([
      {
        id: "oc-1",
        projectId: "p",
        contractCode: "YZ-2026-001",
        contractName: "星光大厦总包主合同",
        ownerName: "建设业主方",
        affiliateNameSnapshot: "施工企业",
        amountCents: 900_000_000n,
        estimatedAmountCents: null,
        signedAt: new Date("2026-10-10T00:00:00.000Z")
      }
    ]);
    const all = await service.list("actor", { section: "contracts", asOf: "2026-10-20" });
    expect(all.rows).toHaveLength(4);
    expect(all.rows.find(r => r.relationship === "owner")).toMatchObject({
      sourceMode: "post_sign_record",
      detailPath: "/合同工作台/已签补录?type=owner&projectId=p"
    });
    expect(all.rows.find(r => r.relationship === "inside")?.sourceMode).toBe("approved_new_contract");

    const postSignOnly = await service.list("actor", {
      section: "contracts",
      asOf: "2026-10-20",
      sourceMode: "post_sign_record"
    });
    expect(postSignOnly.rows.map(r => r.relationship).sort()).toEqual(["outside", "owner", "upward"]);

    const keywordHit = await service.list("actor", {
      section: "contracts",
      asOf: "2026-10-20",
      keyword: "总包主合同"
    });
    expect(keywordHit.rows.map(r => r.reference)).toEqual(["YZ-2026-001"]);

    const sortedAsc = await service.list("actor", {
      section: "contracts",
      asOf: "2026-10-20",
      sort: "amount:asc"
    });
    expect(sortedAsc.rows.map(r => r.amountCents)).toEqual([
      "200000000",
      "500000000",
      "800000000",
      "900000000"
    ]);
  });

  it("emits synthetic opening-paid rows for confirmed simple AND legacy takeovers without detailed payments and annotates advance balances (B8)", async () => {
    const { service, tx, visibility } = harness();
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([["p", ["finance_staff"]]]));
    const activatedAt = new Date("2026-10-18T10:00:00.000Z");
    tx.contract.findMany.mockResolvedValue([
      { id: "c-simple-paid", projectId: "p", code: "HT-S1", name: "极简接管已付合同", counterparty: "供应商1", source: "historical_takeover" },
      { id: "c-simple-adv", projectId: "p", code: "HT-S2", name: "极简接管含预付合同", counterparty: "供应商2", source: "historical_takeover" },
      { id: "c-legacy", projectId: "p", code: "HT-L1", name: "旧接管非极简合同", counterparty: "供应商3", source: "historical_takeover" },
      { id: "c-unconfirmed", projectId: "p", code: "HT-U1", name: "未确认极简接管合同", counterparty: "供应商4", source: "historical_takeover" },
      { id: "c-detailed", projectId: "p", code: "HT-D1", name: "有实付明细接管合同", counterparty: "供应商5", source: "historical_takeover" },
      { id: "c-upward", projectId: "p", code: "DS-U1", name: "对上极简接管合同", counterparty: "我方甲", source: "historical_takeover" }
    ]);
    tx.contractVersion.findMany.mockResolvedValue([
      {
        id: "v-simple-paid", contractId: "c-simple-paid", versionNo: 1, effectiveAt: date,
        signingSubjectType: "our_company", companyEntityIdSnapshot: "company", companyEntityVersionId: "cv", companyEntityNameSnapshot: "我方甲",
        amountCents: 1000000n, amountLimitType: "capped",
        draftData: { simpleTakeover: { entry: "simple_takeover" } }
      },
      {
        id: "v-simple-adv", contractId: "c-simple-adv", versionNo: 1, effectiveAt: date,
        signingSubjectType: "affiliate", companyEntityIdSnapshot: null, companyEntityVersionId: null,
        affiliateAssignmentId: "aff-1", affiliateBusinessPartyVersionId: "aff-v1", affiliateNameSnapshot: "施工企业甲",
        amountCents: 2000000n, amountLimitType: "capped",
        draftData: { simpleTakeover: { entry: "simple_takeover" } }
      },
      {
        id: "v-legacy", contractId: "c-legacy", versionNo: 1, effectiveAt: date,
        signingSubjectType: "our_company", companyEntityIdSnapshot: "company", companyEntityVersionId: "cv", companyEntityNameSnapshot: "我方甲",
        amountCents: 3000000n, amountLimitType: "capped",
        draftData: { historicalTakeover: true }
      },
      {
        id: "v-unconfirmed", contractId: "c-unconfirmed", versionNo: 1, effectiveAt: date,
        signingSubjectType: "our_company", companyEntityIdSnapshot: "company", companyEntityVersionId: "cv", companyEntityNameSnapshot: "我方甲",
        amountCents: 4000000n, amountLimitType: "capped",
        draftData: { simpleTakeover: { entry: "simple_takeover" } }
      },
      {
        id: "v-detailed", contractId: "c-detailed", versionNo: 1, effectiveAt: date,
        signingSubjectType: "our_company", companyEntityIdSnapshot: "company", companyEntityVersionId: "cv", companyEntityNameSnapshot: "我方甲",
        amountCents: 5000000n, amountLimitType: "capped",
        draftData: { simpleTakeover: { entry: "simple_takeover" } }
      },
      {
        id: "v-upward", contractId: "c-upward", versionNo: 1, effectiveAt: date,
        signingSubjectType: "upward", companyEntityIdSnapshot: "company", companyEntityVersionId: "cv",
        affiliateAssignmentId: "aff-1", affiliateBusinessPartyVersionId: "aff-v1", affiliateNameSnapshot: "施工企业甲",
        amountCents: 6000000n, amountLimitType: "capped",
        draftData: { simpleTakeover: { entry: "simple_takeover" }, relationship: "upward" }
      }
    ]);
    tx.contractTakeover.findMany.mockResolvedValue([
      {
        id: "tk-simple-paid", contractId: "c-simple-paid", contractVersionId: "v-simple-paid",
        takeoverStatus: "confirmed", historicalPaidCents: 300000n, historicalAdvancePaidCents: 0n, activatedAt
      },
      {
        id: "tk-simple-adv", contractId: "c-simple-adv", contractVersionId: "v-simple-adv",
        takeoverStatus: "confirmed", historicalPaidCents: 500000n, historicalAdvancePaidCents: 150000n, activatedAt
      },
      {
        id: "tk-legacy", contractId: "c-legacy", contractVersionId: "v-legacy",
        takeoverStatus: "confirmed", historicalPaidCents: 700000n, historicalAdvancePaidCents: 0n, activatedAt
      },
      {
        id: "tk-unconfirmed", contractId: "c-unconfirmed", contractVersionId: "v-unconfirmed",
        takeoverStatus: "pending_review", historicalPaidCents: 800000n, historicalAdvancePaidCents: 0n, activatedAt
      },
      {
        id: "tk-detailed", contractId: "c-detailed", contractVersionId: "v-detailed",
        takeoverStatus: "confirmed", historicalPaidCents: 900000n, historicalAdvancePaidCents: 0n, activatedAt
      },
      {
        id: "tk-upward", contractId: "c-upward", contractVersionId: "v-upward",
        takeoverStatus: "confirmed", historicalPaidCents: 400000n, historicalAdvancePaidCents: 0n, activatedAt
      }
    ]);
    tx.contractTakeoverHistoricalPayment.findMany.mockResolvedValue([
      { id: "hp-detailed-1", takeoverId: "tk-detailed", amountCents: 900000n, paidAt: activatedAt, payerName: "我方甲" }
    ]);

    const result = await service.list("actor", { section: "payments", asOf: "2026-10-19" });

    expect(result.rows.find((r) => r.id === "simple-opening-paid:tk-simple-paid")).toMatchObject({
      relationship: "inside",
      amountCents: "300000",
      actualPayer: "我方甲",
      accountingEffect: "历史合同接管期初已付（核销期初应付/历史已付成本，不扣减当前可用资金）"
    });
    expect(result.rows.find((r) => r.id === "simple-opening-paid:tk-simple-adv")).toMatchObject({
      relationship: "outside",
      amountCents: "650000",
      actualPayer: "施工企业甲",
      accountingEffect: "历史合同接管期初已付（含历史预付余额；核销期初应付/历史已付成本，不扣减当前可用资金）"
    });
    expect(result.rows.find((r) => r.id === "simple-opening-paid:tk-legacy")).toBeUndefined();
    expect(result.rows.find((r) => r.id === "historical-opening-paid:tk-legacy")).toMatchObject({
      relationship: "inside",
      amountCents: "700000",
      sourceMode: "legacy_takeover",
      voucherStatus: "not_applicable"
    });
    expect(result.rows.find((r) => r.id === "simple-opening-paid:tk-unconfirmed")).toBeUndefined();
    expect(result.rows.find((r) => r.id === "historical-opening-paid:tk-unconfirmed")).toBeUndefined();
    expect(result.rows.find((r) => r.id === "simple-opening-paid:tk-detailed")).toBeUndefined();
    expect(result.rows.find((r) => r.id === "historical-opening-paid:tk-detailed")).toBeUndefined();
    expect(result.rows.find((r) => r.id === "simple-opening-paid:tk-upward")).toBeUndefined();
    expect(result.rows.find((r) => r.id === "hp-detailed-1")).toMatchObject({
      relationship: "inside",
      amountCents: "900000"
    });
  });

  it("classifies Option A simple-upward historical takeovers as upward and falls back signingParty to historicalUpwardAuthority (#682)", async () => {
    const upwardDraftData = {
      historicalTakeover: true,
      relationship: "upward",
      simpleTakeover: { entry: "simple_takeover" },
      historicalUpwardAuthority: {
        companyEntityId: "company",
        companyEntityVersionId: "cv",
        companyName: "我方甲",
        affiliate: {
          assignmentId: "aff-1",
          businessPartyVersionId: "aff-v1",
          name: "施工企业甲"
        }
      }
    };
    const { service, tx, visibility } = harness();
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([["p", ["finance_staff"]]]));
    const activatedAt = new Date("2026-10-18T00:00:00.000Z");
    tx.contract.findMany.mockResolvedValue([
      { id: "c-opt-a-upward", projectId: "p", code: "DS-682", name: "对上简易接管合同", counterparty: "我方甲", source: "historical_takeover" }
    ]);
    tx.contractVersion.findMany.mockResolvedValue([
      {
        id: "v-opt-a-upward",
        contractId: "c-opt-a-upward",
        versionNo: 1,
        effectiveAt: date,
        signingSubjectType: "our_company",
        companyEntityIdSnapshot: "company",
        companyEntityVersionId: "cv",
        companyEntityNameSnapshot: "我方甲",
        affiliateAssignmentId: null,
        affiliateBusinessPartyVersionId: null,
        affiliateNameSnapshot: null,
        amountCents: 6000000n,
        amountLimitType: "capped",
        draftData: upwardDraftData
      }
    ]);
    tx.projectAffiliateContractFact.findMany.mockResolvedValue([]);
    tx.projectAffiliateCompanyContract.findMany.mockResolvedValue([]);
    tx.projectOwnerContract.findMany.mockResolvedValue([]);

    const contractsLedger = await service.list("actor", { section: "contracts", asOf: "2026-10-19" });
    expect(contractsLedger.rows).toHaveLength(1);
    expect(contractsLedger.rows[0]).toMatchObject({
      relationship: "upward",
      signingParty: "施工企业甲",
      counterparty: "我方甲",
      accountingEffect: "对上往来依据；不并入下游合同额及项目成本"
    });

    tx.contractTakeover.findMany.mockResolvedValue([
      {
        id: "tk-opt-a-upward",
        contractId: "c-opt-a-upward",
        contractVersionId: "v-opt-a-upward",
        takeoverStatus: "confirmed",
        historicalPaidCents: 400000n,
        historicalAdvancePaidCents: 0n,
        activatedAt
      }
    ]);
    const paymentsLedger = await service.list("actor", { section: "payments", asOf: "2026-10-19" });
    expect(paymentsLedger.rows.find((r) => r.id === "simple-opening-paid:tk-opt-a-upward")).toBeUndefined();

    // contractClassifications selects draftData and returns upward label
    const classificationFindMany = jest.fn().mockResolvedValue([
      {
        id: "v-opt-a-upward",
        signingSubjectType: "our_company",
        companyEntityIdSnapshot: "company",
        companyEntityVersionId: "cv",
        affiliateAssignmentId: null,
        affiliateBusinessPartyVersionId: null,
        draftData: upwardDraftData
      }
    ]);
    const labels = await contractClassifications(
      { contractVersion: { findMany: classificationFindMany } } as never,
      ["v-opt-a-upward"]
    );
    expect(classificationFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ draftData: true })
      })
    );
    expect(labels.get("v-opt-a-upward")).toBe("对上（施工企业—我方）");

    // addContractRelationshipSummaries resolves upward label + construction enterprise signingParty
    const summaryItems = [{ businessType: "contract_version", businessId: "v-opt-a-upward" }] as Array<{
      businessType?: string;
      businessId?: string;
      contractRelationshipLabel?: string;
      signingParty?: string;
      accountingEffect?: string;
    }>;
    await addContractRelationshipSummaries(
      {
        contract: { findMany: jest.fn().mockResolvedValue([]) },
        settlement: { findMany: jest.fn().mockResolvedValue([]) },
        paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
        contractTakeover: { findMany: jest.fn().mockResolvedValue([]) },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "v-opt-a-upward",
              contractId: "c-opt-a-upward",
              signingSubjectType: "our_company",
              companyEntityIdSnapshot: "company",
              companyEntityVersionId: "cv",
              companyEntityNameSnapshot: "我方甲",
              affiliateNameSnapshot: null,
              draftData: upwardDraftData
            }
          ])
        }
      } as never,
      summaryItems
    );
    expect(summaryItems[0]).toMatchObject({
      contractRelationshipLabel: "对上（施工企业—我方）",
      signingParty: "施工企业甲"
    });
  });

  it("全口径结算台账纳入历史接管期初（可读编号、非HT-OPEN）、已签结算、表外/对上/业主补录与旧系统结算，并按来源筛选且不跨关系混加", async () => {
    const { service, tx, visibility } = harness();
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([["p", ["contract_director"]]]));
    tx.contract.findMany.mockResolvedValue([
      { id: "c", projectId: "p", code: "HT1", name: "材料合同", counterparty: "供应商", source: "historical_takeover" },
      { id: "c-none", projectId: "p", code: "HT-NONE", name: "无等级历史合同", counterparty: "班组乙", source: "historical_takeover" },
      { id: "c-voided", projectId: "p", code: "HT-VOID", name: "已作废历史合同", counterparty: "班组丙", source: "historical_takeover", voidedAt: date }
    ]);
    tx.contractVersion.findMany.mockResolvedValue([
      { id: "v2", contractId: "c", versionNo: 2, effectiveAt: date, signingSubjectType: "our_company", companyEntityIdSnapshot: "company", companyEntityVersionId: "cv", companyEntityNameSnapshot: "我方甲", amountCents: 500000000n, amountLimitType: "capped" },
      { id: "v-none", contractId: "c-none", versionNo: 1, effectiveAt: date, signingSubjectType: "affiliate", affiliateAssignmentId: "aff-1", affiliateBusinessPartyVersionId: "bpv-1", affiliateNameSnapshot: "施工企业", companyEntityIdSnapshot: null, companyEntityVersionId: null, companyEntityNameSnapshot: null, amountCents: 200000000n, amountLimitType: "capped" }
    ]);
    tx.settlement.findMany.mockResolvedValue([
      {
        id: "s-open-1",
        projectId: "p",
        contractId: "c",
        contractVersionId: "v2",
        code: "HT-OPEN-tk-1",
        sourceType: "historical_takeover",
        sourceTakeoverId: "tk-1",
        amountCents: 120_000_00n,
        createdAt: date
      },
      {
        id: "s-sys-1",
        projectId: "p",
        contractId: "c",
        contractVersionId: "v2",
        code: "JS-LEGACY-001",
        sourceType: "system",
        sourceTakeoverId: null,
        amountCents: 30_000_00n,
        createdAt: date
      }
    ]);
    tx.contractTakeover.findMany.mockResolvedValue([
      {
        id: "tk-1",
        projectId: "p",
        contractId: "c",
        contractVersionId: "v2",
        historicalInitialSettlementId: "s-open-1",
        historicalSettledCents: 120_000_00n,
        historicalBalanceConfirmedAt: date,
        activatedAt: date,
        createdAt: date
      },
      {
        id: "tk-none-fallback",
        projectId: "p",
        contractId: "c-none",
        contractVersionId: "v-none",
        historicalInitialSettlementId: null,
        historicalSettledCents: 80_000_00n,
        historicalBalanceConfirmedAt: date,
        activatedAt: date,
        createdAt: date
      },
      {
        id: "tk-voided-fallback",
        projectId: "p",
        contractId: "c-voided",
        contractVersionId: "v-none",
        historicalInitialSettlementId: null,
        historicalSettledCents: 77_000_00n,
        historicalBalanceConfirmedAt: date,
        activatedAt: date,
        createdAt: date
      }
    ]);
    tx.$queryRaw.mockResolvedValueOnce([{ database: "local", role: "application", xid: "1", backend: "2", expires: "1234567890" }]);
    tx.$queryRaw.mockResolvedValueOnce([{
      rows: [{
        id: "signed-1",
        projectId: "p",
        contractKind: "upward",
        number: "YSJS-UP-001",
        reviewedAt: date.toISOString(),
        amountYuan: "45000.0000",
        confirmedContractSource: {
          relationship: "upward",
          sourceRecordId: "u",
          sourceVersion: 1,
          contractTypeKey: null,
          name: "对上主合同",
          signingParty: "施工企业",
          counterparty: "我方甲",
          companyEntityId: "company",
          payerKind: "construction_enterprise",
          payerVersionId: "bpv-1",
          counterpartyKind: "participating_company",
          counterpartyVersionId: "cv",
          affiliateAssignmentId: "aff-1",
          affiliateBusinessPartyVersionId: "bpv-1"
        }
      }]
    }]);
    tx.projectUpstreamSettlement.findMany.mockResolvedValue([
      { id: "os-1", projectId: "p", periodLabel: "第1期业主计量", approvingPartyName: "建设业主", affiliateNameSnapshot: "施工企业", approvedAmountCents: 900_000_00n, settledAt: date }
    ]);

    const result = await service.list("actor", { section: "settlements" });
    expect(result).not.toHaveProperty("grandTotal");
    expect(result.rows).toHaveLength(5);

    const openRow = result.rows.find((row) => row.id === "s-open-1");
    expect(openRow).toMatchObject({
      reference: "HT1 · 历史期初",
      sourceMode: "legacy_takeover",
      statusLabel: "历史期初已确认",
      relationship: "inside",
      amountCents: "12000000",
      detailPath: "/历史合同接管?projectId=p&takeoverId=tk-1"
    });
    expect(openRow?.reference).not.toContain("HT-OPEN-");

    const fallbackRow = result.rows.find((row) => row.id === "historical-opening-settlement:tk-none-fallback");
    expect(fallbackRow).toMatchObject({
      reference: "HT-NONE · 历史期初",
      sourceMode: "legacy_takeover",
      relationship: "outside",
      amountCents: "8000000",
      detailPath: "/历史合同接管?projectId=p&takeoverId=tk-none-fallback"
    });

    const signedRow = result.rows.find((row) => row.id === "signed-1");
    expect(signedRow).toMatchObject({
      reference: "YSJS-UP-001",
      sourceMode: "signed_settlement",
      statusLabel: "已复核入账",
      relationship: "upward",
      detailPath: "/结算工作台/已签登记?projectId=p&settlementId=signed-1"
    });

    const ownerRow = result.rows.find((row) => row.id === "os-1");
    expect(ownerRow).toMatchObject({
      sourceMode: "post_sign_record",
      relationship: "owner",
      detailPath: "/业主结算与收款?projectId=p"
    });

    // 4 类关系独立小计，不跨关系混加；tk-1 不重复计数
    expect(result.totals.map((item) => [item.relationship, item.knownAmountCents])).toEqual([
      ["inside", "15000000"],
      ["outside", "8000000"],
      ["upward", "4500000"],
      ["owner", "90000000"]
    ]);

    // 按来源筛选只返回历史接管期初
    tx.$queryRaw.mockResolvedValueOnce([{ database: "local", role: "application", xid: "2", backend: "2", expires: "1234567890" }]);
    tx.$queryRaw.mockResolvedValueOnce([{ rows: [] }]);
    const onlyOpening = await service.list("actor", { section: "settlements", sourceMode: "legacy_takeover" });
    expect(onlyOpening.rows.map((row) => row.id).sort()).toEqual([
      "historical-opening-settlement:tk-none-fallback",
      "s-open-1"
    ]);
  });

  it("classifies owner_payment_to_company into owner receipts (including reversals) without misclassifying as upward", async () => {
    const receiptDate = new Date("2026-12-10T02:00:00.000Z");
    const reversalDate = new Date("2026-12-12T02:00:00.000Z");
    const tx = {
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-self", name: "水务局运维项目" }]) },
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateCompanyContract: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      operatingFact: { findMany: jest.fn().mockResolvedValue([]) },
      upwardReceiptMatch: { findMany: jest.fn().mockResolvedValue([]) },
      projectUpstreamFundFact: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "owner-direct-1",
            projectId: "p-self",
            factType: "owner_payment_to_company",
            description: "业主预付款直付我方总包",
            affiliateNameSnapshot: "甲总包建工有限公司",
            counterpartyName: "市水务局",
            companyEntityId: "co-gc-1",
            amountCents: 30000000n,
            effectDirection: "increase",
            occurredAt: receiptDate,
            createdAt: receiptDate,
            recordedByUserId: "u-cashier"
          },
          {
            id: "owner-direct-rev-1",
            projectId: "p-self",
            factType: "owner_payment_to_company",
            description: "业主直付冲减",
            affiliateNameSnapshot: "甲总包建工有限公司",
            counterpartyName: "市水务局",
            companyEntityId: "co-gc-1",
            amountCents: 5000000n,
            effectDirection: "decrease",
            occurredAt: reversalDate,
            createdAt: reversalDate,
            recordedByUserId: "u-fin-dir"
          }
        ])
      }
    };
    const service = new ContractRelationshipLedgerService(
      { $transaction: async <T>(run: (client: unknown) => Promise<T>) => run(tx) } as never,
      {
        visibleProjectIdsInTransaction: async () => ["p-self"],
        effectiveRoleKeysByProjectInTransaction: async () => new Map([["p-self", ["finance_director"]]])
      } as never
    );

    const ledger = await service.list("actor", { section: "receipts", asOf: "2026-12-20" });
    expect(tx.projectUpstreamFundFact.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "confirmed",
          factType: { in: ["owner_payment_to_affiliate", "owner_payment_to_company", "affiliate_remittance_to_company"] }
        })
      })
    );
    expect(ledger.rows).toHaveLength(2);
    expect(ledger.rows.every((r) => r.relationship === "owner")).toBe(true);
    expect(ledger.rows.find((r) => r.id === "owner-direct-1")).toMatchObject({
      relationship: "owner",
      name: "业主直接到账",
      signingParty: "甲总包建工有限公司",
      counterparty: "市水务局",
      actualPayer: "市水务局",
      companyEntityId: "co-gc-1",
      amountCents: "30000000"
    });
    expect(ledger.rows.find((r) => r.id === "owner-direct-rev-1")).toMatchObject({
      relationship: "owner",
      amountCents: "-5000000"
    });
    expect(ledger.totals).toEqual([
      expect.objectContaining({
        relationship: "owner",
        count: 2,
        knownAmountCents: "25000000"
      })
    ]);
    expect(ledger.companies).toEqual([{ id: "co-gc-1", name: "甲总包建工有限公司" }]);

    const upwardOnly = await service.list("actor", { section: "receipts", relationship: "upward", asOf: "2026-12-20" });
    expect(upwardOnly.rows).toHaveLength(0);

    const companyFiltered = await service.list("actor", { section: "receipts", companyEntityId: "co-gc-1", asOf: "2026-12-20" });
    expect(companyFiltered.rows).toHaveLength(2);
  });

  it("includes convertedTempAdvances, nets refunds/corrections, and applies NONE/deducted/proxy rules on simple opening paid", async () => {
    const { service, tx, visibility } = harness();
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([["p", ["finance_staff"]]]));
    const activatedAt = new Date("2026-10-18T00:00:00.000Z");
    const paidAt = new Date("2026-10-19T00:00:00.000Z");
    tx.contract.findMany.mockResolvedValue([
      { id: "c-none", projectId: "p", code: "HT-NONE", name: "无等级简易", counterparty: "乙A", source: "historical_takeover" },
      { id: "c-a", projectId: "p", code: "HT-A", name: "A级简易", counterparty: "乙B", source: "historical_takeover" }
    ]);
    tx.contractVersion.findMany.mockResolvedValue([
      {
        id: "v-none", contractId: "c-none", versionNo: 1, effectiveAt: date,
        signingSubjectType: "our_company", companyEntityIdSnapshot: "company", companyEntityVersionId: "cv", companyEntityNameSnapshot: "我方甲",
        amountCents: 1000000n, amountLimitType: "capped",
        draftData: { simpleTakeover: { entry: "simple_takeover" } }
      },
      {
        id: "v-a", contractId: "c-a", versionNo: 1, effectiveAt: date,
        signingSubjectType: "our_company", companyEntityIdSnapshot: "company", companyEntityVersionId: "cv", companyEntityNameSnapshot: "我方甲",
        amountCents: 2000000n, amountLimitType: "capped",
        draftData: { simpleTakeover: { entry: "simple_takeover" } }
      }
    ]);
    tx.contractTakeover.findMany.mockResolvedValue([
      {
        id: "tk-none", contractId: "c-none", contractVersionId: "v-none",
        takeoverLevel: "NONE", takeoverStatus: "confirmed",
        historicalPaidCents: 500000n, historicalAdvancePaidCents: 200000n, historicalAdvanceDeductedCents: 0n,
        historicalProxyPaidCents: 50000n, activatedAt
      },
      {
        id: "tk-a", contractId: "c-a", contractVersionId: "v-a",
        takeoverLevel: "A", takeoverStatus: "confirmed",
        historicalPaidCents: 400000n, historicalAdvancePaidCents: 150000n, historicalAdvanceDeductedCents: 50000n,
        historicalProxyPaidCents: 30000n, activatedAt
      }
    ]);
    tx.paymentRequest.findMany.mockResolvedValue([
      { id: "pr-1", code: "FK-001", projectId: "p", contractId: "c-a", contractVersionId: "v-a" }
    ]);
    tx.paymentExecution.findMany.mockResolvedValue([
      {
        id: "exec-1", paymentRequestId: "pr-1", amountCents: 100000n, paidAt,
        companyEntityIdSnapshot: "company", companyEntityNameSnapshot: "我方甲",
        paymentSubjectType: "our_company", payerAttestation: null
      }
    ]);
    Object.assign(tx, {
      paymentExecutionRefund: {
        findMany: jest.fn().mockResolvedValue([{ paymentExecutionId: "exec-1", amountCents: 25000n }])
      },
      paymentExecutionCorrection: {
        findMany: jest.fn().mockResolvedValue([{ paymentExecutionId: "exec-1", amountDeltaCents: -10000n }])
      },
      temporaryContractAdvanceContractConversion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "conv-1", temporaryAdvanceId: "adv-1", contractId: "c-a", contractVersionId: "v-a",
            amountCents: 80000n, convertedAt: paidAt, convertedByUserId: "u-1",
            advance: {
              id: "adv-1", code: "ZFK-001", payerCompanyEntityId: "company",
              payerCompanyNameSnapshot: "我方甲", applicantUserId: "u-1",
              executions: [{ paidAt }]
            }
          }
        ])
      }
    });

    const result = await service.list("actor", { section: "payments", asOf: "2026-10-20" });
    // NONE level: 500000 paid (already includes 200000 advance) + 50000 proxy = 550000
    expect(result.rows.find((r) => r.id === "simple-opening-paid:tk-none")).toMatchObject({
      amountCents: "550000"
    });
    // P0-5: A level keeps full historical advance paid (deduction on legacy Settlement never moves it into historicalPaidCents):
    // 400000 paid + 150000 full advance + 30000 proxy = 580000
    expect(result.rows.find((r) => r.id === "simple-opening-paid:tk-a")).toMatchObject({
      amountCents: "580000"
    });
    // execution net: 100000 - 25000 refund - 10000 correction = 65000
    expect(result.rows.find((r) => r.id === "exec-1")).toMatchObject({
      amountCents: "65000"
    });
    // converted temp advance included
    expect(result.rows.find((r) => r.id === "temp-advance-conversion:conv-1")).toMatchObject({
      reference: "ZFK-001",
      amountCents: "80000"
    });
  });

  it("B7 & B16: preserves V2 unlimited null amount (never ¥0.00), preserves V2 4-decimal precision without supplements, and exposes authoritative contractId", async () => {
    const { service, tx } = harness();
    tx.contract.findMany.mockResolvedValue([
      { id: "c-v2-open", projectId: "p", code: "HT-OPEN", name: "V2敞口合同", counterparty: "乙1" },
      { id: "c-v2-prec", projectId: "p", code: "HT-PREC", name: "V2四位小数合同", counterparty: "乙2" }
    ]);
    tx.contractVersion.findMany.mockResolvedValue([
      {
        id: "v-open",
        contractId: "c-v2-open",
        versionNo: 1,
        effectiveAt: date,
        signingSubjectType: "our_company",
        companyEntityIdSnapshot: "company",
        companyEntityVersionId: "cv",
        companyEntityNameSnapshot: "我方甲",
        numericProtocolVersion: 2,
        amountYuan: null,
        amountCents: 0n,
        amountLimitType: "capped"
      },
      {
        id: "v-prec",
        contractId: "c-v2-prec",
        versionNo: 1,
        effectiveAt: date,
        signingSubjectType: "our_company",
        companyEntityIdSnapshot: "company",
        companyEntityVersionId: "cv",
        companyEntityNameSnapshot: "我方甲",
        numericProtocolVersion: 2,
        amountYuan: "12345.6789",
        amountCents: 1234568n,
        amountLimitType: "capped"
      }
    ]);
    tx.projectAffiliateContractFact.findMany.mockResolvedValue([]);
    tx.projectAffiliateCompanyContract.findMany.mockResolvedValue([]);

    const result = await service.list("actor", { section: "contracts", asOf: "2026-10-20" });
    const openRow = result.rows.find((r) => r.id === "v-open");
    const precRow = result.rows.find((r) => r.id === "v-prec");

    expect(openRow).toMatchObject({
      id: "v-open",
      contractId: "c-v2-open",
      amountCents: null
    });
    expect(openRow?.amountYuan).toBeUndefined();
    expect(precRow).toMatchObject({
      id: "v-prec",
      contractId: "c-v2-prec",
      amountCents: null,
      amountYuan: "12345.6789"
    });
    expect(result.totals.find((t) => t.relationship === "inside")).toMatchObject({
      count: 2,
      unknownAmountCount: 1,
      knownAmountYuan: "12345.6789"
    });
  });

  it("B20: does not filter contractVersion by effectiveAt <= cutoff on payments/settlements section so historical asOf backdating does not degrade rows to unclassified", async () => {
    const { service, tx, visibility } = harness();
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([["p", ["finance_staff"]]]));
    tx.paymentRequest.findMany.mockResolvedValue([
      { id: "pr-back", contractId: "c", contractVersionId: "v2", code: "FK-BACK" }
    ]);
    tx.paymentExecution.findMany.mockResolvedValue([
      { id: "pe-back", paymentRequestId: "pr-back", amountCents: 50_000n, paidAt: new Date("2026-10-10T00:00:00.000Z"), paymentSubjectType: "our_company" }
    ]);
    const result = await service.list("actor", { section: "payments", asOf: "2026-10-15" });
    expect(tx.contractVersion.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          effectiveAt: { not: null }
        })
      })
    );
    expect(result.rows.find((r) => r.id === "pe-back")).toMatchObject({
      contractId: "c",
      relationship: "inside"
    });
  });

  it("tightens section=payments strictly to SENSITIVE_LEDGER_READ_ROLE_KEYS (rejects contract_staff, material_director, super_admin)", async () => {
    const { service, visibility, tx } = harness();
    for (const deniedRole of ["contract_staff", "material_staff", "material_director", "engineering_director", "super_admin"] as const) {
      visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([["p", [deniedRole]]]));
      await expect(service.list("actor", { section: "payments" })).rejects.toThrow("无权读取合同付款台账");
      await expect(service.list("actor", { section: "payments", projectId: "p" })).rejects.toThrow("无权读取合同付款台账");
    }
    expect(tx.paymentExecution.findMany).not.toHaveBeenCalled();

    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([["p", ["contract_director"]]]));
    await expect(service.list("actor", { section: "payments" })).resolves.toMatchObject({ rows: [] });
  });

  it("B6 & B8: applies latest confirmed correctedPaidAt to occurredAt/asOf/dateFrom-dateTo, omits 100%-refunded 0-net executions from row count, and populates payment sourceMode & voucherStatus", async () => {
    const { service, tx, visibility } = harness();
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([["p", ["finance_director"]]]));
    tx.paymentRequest.findMany.mockResolvedValue([
      { id: "pr-1", code: "FK-CORR-DATE", projectId: "p", contractId: "c", contractVersionId: "v2" },
      { id: "pr-2", code: "FK-FULL-REFUND", projectId: "p", contractId: "c", contractVersionId: "v2" }
    ]);
    tx.paymentExecution.findMany.mockResolvedValue([
      {
        id: "exec-date-moved",
        paymentRequestId: "pr-1",
        amountCents: 100_000n,
        paidAt: new Date("2026-12-31T00:00:00.000Z"),
        voucherFileId: "vf-1",
        companyEntityIdSnapshot: "company",
        companyEntityNameSnapshot: "我方甲",
        paymentSubjectType: "our_company",
        payerAttestation: null
      },
      {
        id: "exec-100-refunded",
        paymentRequestId: "pr-2",
        amountCents: 80_000n,
        paidAt: new Date("2026-12-10T00:00:00.000Z"),
        voucherFileId: null,
        companyEntityIdSnapshot: "company",
        companyEntityNameSnapshot: "我方甲",
        paymentSubjectType: "our_company",
        payerAttestation: null
      }
    ]);
    Object.assign(tx, {
      paymentExecutionRefund: {
        findMany: jest.fn().mockResolvedValue([
          { paymentExecutionId: "exec-100-refunded", amountCents: 80_000n }
        ])
      },
      paymentExecutionCorrection: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "corr-1",
            paymentExecutionId: "exec-date-moved",
            amountDeltaCents: 0n,
            correctedPaidAt: new Date("2026-12-15T00:00:00.000Z"),
            confirmedAt: new Date("2026-12-16T00:00:00.000Z"),
            createdAt: new Date("2026-12-16T00:00:00.000Z")
          }
        ])
      },
      registeredPaymentVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionOutboundLoanOffset: { findMany: jest.fn().mockResolvedValue([]) }
    });

    const result = await service.list("actor", {
      section: "payments",
      asOf: "2026-12-20",
      dateFrom: "2026-12-14",
      dateTo: "2026-12-16",
      sourceMode: "company_execution"
    });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      id: "exec-date-moved",
      paymentRequestId: "pr-1",
      sourceMode: "company_execution",
      voucherStatus: "uploaded",
      voucherStatusLabel: "已传凭证",
      occurredAt: "2026-12-15T00:00:00.000Z",
      amountCents: "100000"
    });
    expect(result.totals).toEqual([
      expect.objectContaining({ relationship: "inside", count: 1, knownAmountCents: "100000" })
    ]);
    expect(
      (tx as unknown as { paymentExecutionOutboundLoanOffset: { findMany: jest.Mock } })
        .paymentExecutionOutboundLoanOffset.findMany
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "confirmed",
          reversedAt: null
        })
      })
    );
    expect(
      (tx as unknown as { paymentExecutionCorrection: { findMany: jest.Mock } })
        .paymentExecutionCorrection.findMany
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ confirmedAt: "asc" }, { createdAt: "asc" }, { id: "asc" }]
      })
    );
  });

  it("B4: includes new ProjectOwnerSettlementEntry rows in settlements ledger alongside legacy ProjectUpstreamSettlement with exact 4-decimal precision", async () => {
    const { service, tx, visibility } = harness();
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(
      new Map([["p", ["budget_director"]]])
    );
    (tx as Record<string, unknown>).projectOwnerSettlementEntry = {
      findMany: jest.fn().mockResolvedValue([
        {
          id: "ose-1",
          projectId: "p",
          ownerName: "城投业主集团",
          ownerSubjectId: "owner:城投业主集团",
          settledAt: new Date("2026-10-18T00:00:00.000Z"),
          amountYuan: { toString: () => "350000.1234" },
          affiliateAssignmentId: "aff-1",
          affiliateBusinessPartyVersionId: "bpv-1",
          voucherFileId: "f-1",
          voucherSha256: "a".repeat(64),
          recordedByUserId: "u-rec",
          recordedAt: new Date("2026-10-19T02:00:00.000Z"),
          periodLabel: "2026年10月业主产值结算",
          remark: "新表业主结算"
        }
      ])
    };
    (tx as Record<string, unknown>).projectAffiliateAssignment = {
      findMany: jest.fn().mockResolvedValue([
        { id: "aff-1", affiliateNameSnapshot: "华建施工集团" }
      ])
    };
    tx.projectUpstreamSettlement.findMany.mockResolvedValue([
      {
        id: "us-legacy-1",
        projectId: "p",
        periodLabel: "历史第1期业主结算",
        approvingPartyName: "城投业主集团",
        affiliateNameSnapshot: "华建施工集团",
        approvedAmountCents: 15_000_000n,
        settledAt: new Date("2026-10-10T00:00:00.000Z"),
        createdAt: new Date("2026-10-10T00:00:00.000Z"),
        recordedByUserId: "u-rec"
      }
    ]);

    const result = await service.list("actor", { section: "settlements", asOf: "2026-10-19" });
    const newEntryRow = result.rows.find((r) => r.id === "ose-1");
    expect(newEntryRow).toMatchObject({
      relationship: "owner",
      sourceMode: "post_sign_record",
      reference: "2026年10月业主产值结算",
      signingParty: "城投业主集团",
      counterparty: "华建施工集团",
      amountYuan: "350000.1234",
      amountCents: null,
      detailPath: "/业主结算与收款?projectId=p"
    });
    const ownerTotal = result.totals.find((t) => t.relationship === "owner");
    expect(ownerTotal).toMatchObject({
      count: 2,
      knownAmountYuan: "500000.1234"
    });
  });

  it("B11 + B19 + 14-role settlement ledger alignment: enforces 14-role access (blocks super_admin/material_staff, allows 4 new roles) and role-safe detailPaths", async () => {
    const { service, tx, visibility } = harness();

    // super_admin & material_staff denied on settlements
    for (const deniedRole of ["super_admin", "material_staff", "engineering_director", "employee"]) {
      visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(
        new Map([["p", [deniedRole]]])
      );
      await expect(service.list("actor", { section: "settlements" })).rejects.toThrow(
        "当前岗位无权读取结算台账"
      );
    }

    // 4 newly added roles allowed on settlements, STILL denied on payments
    for (const addedRole of ["contract_staff", "budget_staff", "material_director", "budget_director"]) {
      visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(
        new Map([["p", [addedRole]]])
      );
      await expect(service.list("actor", { section: "settlements" })).resolves.toBeDefined();
      await expect(service.list("actor", { section: "payments" })).rejects.toThrow(
        "当前岗位无权读取合同付款台账"
      );
    }

    // B19 detailPath safety for outside/upward & signed_settlement:
    tx.projectAffiliateSettlementFact.findMany.mockImplementation(async (q) =>
      q.select
        ? []
        : [
            {
              id: "ext-s-1",
              projectId: "p",
              contractLedgerId: "e",
              affiliateCompanyContractId: null,
              periodLabel: "12月表外结算",
              affiliateNameSnapshot: "施工企业",
              counterpartyName: "班组甲",
              amountCents: 100_000n,
              effectDirection: "increase",
              settledAt: date,
              createdAt: date
            }
          ]
    );

    // budget_staff lacks /项目经营, /结算工作台/已签登记, and unrelated legacy /结算管理/:id => empty detailPath for in-page summary modal
    tx.settlement.findMany.mockResolvedValue([
      {
        id: "leg-eff-other",
        code: "JS-LEG-OTHER",
        projectId: "p",
        contractId: "c",
        contractVersionId: "v",
        amountCents: 50_000n,
        status: "effective",
        preparedByUserId: "u-someone-else",
        periodEnd: date,
        createdAt: date
      },
      {
        id: "leg-eff-mine",
        code: "JS-LEG-MINE",
        projectId: "p",
        contractId: "c",
        contractVersionId: "v",
        amountCents: 60_000n,
        status: "effective",
        preparedByUserId: "actor",
        periodEnd: date,
        createdAt: date
      }
    ]);
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(
      new Map([["p", ["budget_staff"]]])
    );
    tx.$queryRaw.mockResolvedValueOnce([{ database: "local", role: "application", xid: "1", backend: "2", expires: "1234567890" }]);
    tx.$queryRaw.mockResolvedValueOnce([
      {
        rows: [
          {
            id: "signed-ro-1",
            projectId: "p",
            contractKind: "downstream",
            number: "JS-RO-1",
            reviewedAt: date.toISOString(),
            amountYuan: "1000.0000",
            confirmedContractSource: {
              relationship: "inside",
              sourceRecordId: "v2",
              sourceVersion: 2,
              contractTypeKey: null,
              name: "材料合同",
              signingParty: "我方甲",
              counterparty: "供应商",
              companyEntityId: "company",
              payerKind: "participating_company",
              payerVersionId: "cv",
              counterpartyKind: "downstream_counterparty",
              counterpartyVersionId: null,
              affiliateAssignmentId: null,
              affiliateBusinessPartyVersionId: null
            }
          }
        ]
      }
    ]);
    const budgetView = await service.list("actor", { section: "settlements" });
    expect(budgetView.rows.find((r) => r.id === "ext-s-1")?.detailPath).toBe("");
    expect(budgetView.rows.find((r) => r.id === "signed-ro-1")?.detailPath).toBe("");
    expect(budgetView.rows.find((r) => r.id === "leg-eff-other")?.detailPath).toBe("");
    expect(budgetView.rows.find((r) => r.id === "leg-eff-mine")?.detailPath).toBe("/结算管理/leg-eff-mine");

    // material_director HAS /项目经营 => gets affiliate-business settlement path (never /合同工作台/已签补录!)
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(
      new Map([["p", ["material_director"]]])
    );
    const matDirView = await service.list("actor", { section: "settlements" });
    expect(matDirView.rows.find((r) => r.id === "ext-s-1")?.detailPath).toBe(
      "/项目经营?projectId=p&tab=affiliate-business&subTab=settlement"
    );

    // B11: contracts section reads owner contract supplements with status IN ["effective", "confirmed"]
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(
      new Map([["p", ["contract_director"]]])
    );
    tx.projectOwnerContract.findMany.mockResolvedValue([
      {
        id: "oc-b11",
        projectId: "p",
        contractCode: "YZ-B11",
        contractName: "业主主合同",
        ownerName: "城投业主",
        affiliateNameSnapshot: "施工企业",
        amountCents: 10_000_000n,
        estimatedAmountCents: null,
        signedAt: date,
        createdAt: date
      }
    ]);
    (tx as Record<string, unknown>).projectOwnerContractSupplement = {
      findMany: jest.fn().mockResolvedValue([
        {
          ownerContractId: "oc-b11",
          status: "confirmed",
          changeDirection: "increase",
          amountDeltaCents: 2_000_000n
        }
      ])
    };
    const contractsRes = await service.list("actor", { section: "contracts" });
    expect(
      ((tx as Record<string, unknown>).projectOwnerContractSupplement as { findMany: jest.Mock })
        .findMany
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: { in: ["effective", "confirmed"] } })
      })
    );
    expect(contractsRes.rows.find((r) => r.id === "oc-b11")?.amountCents).toBe("12000000");
  });

  it("P0 RBAC: requireExportRole enforces per-project export permissions for dual-project users and blocks super_admin on contracts/receipts", async () => {
    const { service, tx, visibility } = harness();
    visibility.visibleProjectIdsInTransaction.mockResolvedValue(["pA", "pB"]);
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(
      new Map([
        ["pA", ["contract_staff"]],
        ["pB", ["project_manager"]]
      ])
    );
    tx.project.findMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) =>
      [
        { id: "pA", name: "项目A" },
        { id: "pB", name: "项目B" }
      ].filter((p) => where.id.in.includes(p.id))
    );
    tx.contract.findMany.mockImplementation(async ({ where }: { where: { projectId: { in: string[] } } }) =>
      [
        { id: "cA", projectId: "pA", code: "HT-A", name: "项目A合同", counterparty: "供应商A" },
        { id: "cB", projectId: "pB", code: "HT-B", name: "项目B合同", counterparty: "供应商B" }
      ].filter((c) => where.projectId.in.includes(c.projectId))
    );
    tx.contractVersion.findMany.mockResolvedValue([
      { id: "vA", contractId: "cA", versionNo: 1, signingSubjectType: "our_company", companyEntityIdSnapshot: "co1", companyEntityNameSnapshot: "甲公司", amountCents: 10000n, effectiveAt: date },
      { id: "vB", contractId: "cB", versionNo: 1, signingSubjectType: "our_company", companyEntityIdSnapshot: "co1", companyEntityNameSnapshot: "甲公司", amountCents: 20000n, effectiveAt: date }
    ]);
    tx.projectAffiliateContractFact.findMany.mockResolvedValue([]);
    tx.projectAffiliateCompanyContract.findMany.mockResolvedValue([]);

    // 1. Explicit export of non-exportable project B MUST be rejected with 403
    await expect(
      service.list("dual-user", { section: "contracts", projectId: "pB" }, { requireExportRole: true })
    ).rejects.toThrow("缺少导出所选项目台账的岗位权限");

    // 2. Global export without projectId exports ONLY exportable project A (never project B!)
    const exportedAll = await service.list("dual-user", { section: "contracts" }, { requireExportRole: true });
    expect(exportedAll.rows.map((r) => r.projectId)).toEqual(["pA"]);

    // 3. Payment export where pA lacks payment read (contract_staff) and pB lacks export role (project_manager) MUST reject
    await expect(
      service.list("dual-user", { section: "payments" }, { requireExportRole: true })
    ).rejects.toThrow("缺少导出所选项目台账的岗位权限");

    // 4. super_admin MUST be rejected on contracts and receipts (with and without projectId)
    visibility.visibleProjectIdsInTransaction.mockResolvedValue(["pA"]);
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([["pA", ["super_admin"]]]));
    await expect(service.list("admin", { section: "contracts" })).rejects.toThrow("系统管理员仅限技术运维");
    await expect(service.list("admin", { section: "contracts", projectId: "pA" })).rejects.toThrow("系统管理员仅限技术运维");
    await expect(service.list("admin", { section: "receipts" })).rejects.toThrow("无权读取收款");
    await expect(service.list("admin", { section: "receipts", projectId: "pA" })).rejects.toThrow("无权读取收款");
  });

  it("P1-5/P1-8/P1-9: enforces role-safe detailPaths, 4-decimal non-zero summary + economic review documentAmount preservation, and skips upward in payments", async () => {
    const { service, tx, visibility } = harness();

    // P1-5: contracts outside/upward detailPath -> empty for non-overview non-contract_staff (e.g. budget_staff), populated for contract_staff
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([["p", ["budget_staff"]]]));
    const budgetContracts = await service.list("u-budget", { section: "contracts" });
    expect(budgetContracts.rows.find((r) => r.id === "e")?.detailPath).toBe("");
    expect(budgetContracts.rows.find((r) => r.id === "u")?.detailPath).toBe("");

    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([["p", ["contract_staff"]]]));
    const staffContracts = await service.list("u-staff", { section: "contracts" });
    expect(staffContracts.rows.find((r) => r.id === "e")?.detailPath).toBe("/合同工作台/已签补录?type=outside&projectId=p");
    expect(staffContracts.rows.find((r) => r.id === "u")?.detailPath).toBe("/合同工作台/已签补录?type=upward&projectId=p");

    // P1-5: payments historical takeover & affiliate/proxy detailPath safety
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([["p", ["comprehensive_staff"]]]));
    tx.projectProxyPayment.findMany.mockResolvedValue([
      { id: "pp-1", projectId: "p", contractId: "c", paidAt: date, amountCents: 1000n, affiliateNameSnapshot: "施企", paidTargetName: "班组" }
    ]);
    tx.projectAffiliatePaymentFact.findMany.mockResolvedValue([
      { id: "apf-1", projectId: "p", contractLedgerId: "e", paymentRequestId: null, paidAt: date, amountCents: 2000n, effectDirection: "increase", affiliateNameSnapshot: "施企", counterpartyName: "班组" }
    ]);
    tx.contractProxyExecution.findMany.mockResolvedValue([
      {
        id: "cpe-1", projectId: "p", paymentRequestId: null, entryKind: "payment", amountCents: 3000n, occurredAt: date, status: "confirmed",
        frozenSource: { contractRelationship: "inside", reference: "HT-1", counterparty: "乙", companyEntityId: "co1", debtor: { kind: "participating_company", id: "co1", name: "甲" }, actualPayer: { kind: "participating_company", id: "co2", name: "丙" }, payee: { kind: "counterparty", id: "cp1", name: "乙" } }
      }
    ]);
    tx.contractTakeover.findMany.mockResolvedValue([
      { id: "tk-up", contractId: "c-up", contractVersionId: "v-up", takeoverStatus: "confirmed", activatedAt: date, historicalPaidCents: 5000n },
      { id: "tk-in", contractId: "c", contractVersionId: "v2", takeoverStatus: "confirmed", activatedAt: date, historicalPaidCents: 4000n }
    ]);
    tx.contractTakeoverHistoricalPayment.findMany.mockResolvedValue([
      { id: "hp-up", takeoverId: "tk-up", amountCents: 5000n, paidAt: date, payerName: "施企" },
      { id: "hp-in", takeoverId: "tk-in", amountCents: 4000n, paidAt: date, payerName: "甲公司" }
    ]);
    tx.contract.findMany.mockResolvedValue([
      { id: "c", projectId: "p", code: "HT1", name: "钢筋", counterparty: "供应商" },
      { id: "c-up", projectId: "p", code: "UP1", name: "对上合同", counterparty: "甲公司" }
    ]);
    tx.contractVersion.findMany.mockResolvedValue([
      { id: "v2", contractId: "c", versionNo: 2, signingSubjectType: "our_company", companyEntityIdSnapshot: "c1", companyEntityNameSnapshot: "我方甲", amountCents: 500000000n, effectiveAt: date, documentContentRevision: 1 },
      {
        id: "v-up",
        contractId: "c-up",
        versionNo: 1,
        signingSubjectType: "upward",
        affiliateAssignmentId: "aa-1",
        affiliateBusinessPartyVersionId: "bpv-1",
        affiliateNameSnapshot: "施企",
        companyEntityIdSnapshot: "c1",
        companyEntityNameSnapshot: "我方甲",
        amountCents: 100000n,
        effectiveAt: date,
        documentContentRevision: 1
      }
    ]);
    tx.paymentRequest.findMany.mockResolvedValue([
      { id: "pr-up", contractId: "c-up", contractVersionId: "v-up", code: "FK-UP" }
    ]);
    tx.paymentExecution.findMany.mockResolvedValue([
      { id: "pe-up", paymentRequestId: "pr-up", amountCents: 6000n, paidAt: date, paymentSubjectType: "our_company", companyEntityNameSnapshot: "我方甲" }
    ]);

    const compPayments = await service.list("u-comp-staff", { section: "payments" });
    // comprehensive_staff lacks PROJECT_OVERVIEW_READ_ROLE_KEYS and HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS
    expect(compPayments.rows.find((r) => r.id === "pp-1")?.detailPath).toBe("");
    expect(compPayments.rows.find((r) => r.id === "apf-1")?.detailPath).toBe("");
    expect(compPayments.rows.find((r) => r.id === "cpe-1")?.detailPath).toBe("");
    expect(compPayments.rows.find((r) => r.id === "hp-in")?.detailPath).toBe("");
    // P1-9: upward rows are skipped across ALL payment sources!
    expect(compPayments.rows.find((r) => r.id === "hp-up")).toBeUndefined();
    expect(compPayments.rows.find((r) => r.id === "pe-up")).toBeUndefined();
    expect(compPayments.rows.every((r) => r.relationship !== "upward")).toBe(true);

    // P1-8: 4-decimal-only summary never zeroes knownAmountCents, and economic review preserves documentAmountYuan/Cents
    visibility.effectiveRoleKeysByProjectInTransaction.mockResolvedValue(new Map([["p", ["contract_director"]]]));
    tx.contract.findMany.mockResolvedValue([{ id: "c4", projectId: "p", code: "HT-4DEC", name: "四位小数合同", counterparty: "供应商" }]);
    tx.contractVersion.findMany.mockResolvedValue([
      {
        id: "v4", contractId: "c4", versionNo: 1, signingSubjectType: "our_company",
        companyEntityIdSnapshot: "c1", companyEntityNameSnapshot: "我方甲",
        numericProtocolVersion: 2, amountCents: 10001n, amountYuan: "100.0050",
        effectiveAt: date, documentContentRevision: 1
      }
    ]);
    tx.projectAffiliateContractFact.findMany.mockResolvedValue([]);
    tx.projectAffiliateCompanyContract.findMany.mockResolvedValue([]);
    tx.projectOwnerContract.findMany.mockResolvedValue([]);
    tx.contractEconomicReview.findMany.mockResolvedValue([
      {
        id: "rev-4", projectId: "p", status: "confirmed", confirmedAt: date, updatedAt: date,
        leftSourceRef: "contract:c4",
        rightSourceRef: "affiliate:other-ledger",
        frozenSources: [{ ref: "contract:c4", version: "v4:1" }],
        coverage: [
          {
            numericProtocolVersion: 2,
            scope: "重叠范围",
            leftAmountCents: null,
            rightAmountCents: null,
            leftAmountYuan: "10.0000",
            rightAmountYuan: "10.0000",
            owner: "right"
          }
        ]
      }
    ]);
    const preciseReviewed = await service.list("u-dir", { section: "contracts" });
    expect(preciseReviewed.rows[0]).toMatchObject({
      id: "v4",
      documentAmountYuan: "100.0050",
      documentAmountCents: "10001",
      amountYuan: "90.0050",
      amountCents: null
    });
    expect(preciseReviewed.totals[0]).toMatchObject({
      relationship: "inside",
      knownAmountYuan: "90.0050",
      knownAmountCents: "9001",
      count: 1
    });
  });

});
