import { additionalApprovalFacts } from "./approval-business-facts";
const form = { title: "业务审批单", code: "TEST-001", companyName: "测试公司", projectId: null, summary: [] };
const logs = [{ metadata: { form } }];
describe("formal PDF source validity", () => {
  it.each(["no_invoice_confirmation", "invoice_exception_confirmation"])("blocks reversed %s even when an old instance still says approved", async businessType => {
    const tx = { noInvoiceConfirmation: { findUnique: jest.fn().mockResolvedValue({ status: "reversed" }) },
      invoiceExceptionConfirmation: { findUnique: jest.fn().mockResolvedValue({ status: "reversed" }) } };
    await expect(additionalApprovalFacts(tx as never, businessType, "source", logs)).rejects.toThrow("已失效");
  });
  it("blocks a revoked receipt review and allows the separate current review", async () => {
    const tx = { spotProcurementReceiptReview: {
      findUnique: jest.fn().mockResolvedValue({ decision: "approved" }),
      findFirst: jest.fn().mockResolvedValueOnce({ id: "reversal" }).mockResolvedValueOnce(null)
    } };
    await expect(additionalApprovalFacts(tx as never, "spot_procurement_receipt", "old-review", logs)).rejects.toThrow("已失效");
    await expect(additionalApprovalFacts(tx as never, "spot_procurement_receipt", "new-review", logs)).resolves.toEqual(form);
  });
  it.each([null, { status: "cancelled" }, { status: "pending_approval" }])("blocks invalid seal task %j despite approved historical evidence", async source => {
    const tx = { contractSealTask: { findUnique: jest.fn().mockResolvedValue(source) } };
    await expect(additionalApprovalFacts(tx as never, "contract_seal", "seal", logs)).rejects.toThrow("用章审批已失效");
  });
  it.each(["in_seal", "completed"])("allows the approved seal task in %s", async status => {
    const tx = { contractSealTask: { findUnique: jest.fn().mockResolvedValue({ status }) } };
    await expect(additionalApprovalFacts(tx as never, "contract_seal", "seal", logs)).resolves.toEqual(form);
  });
  it("binds fund execution business data to the exact approval instance", async () => {
    const tx = { fundExecutionCase: { findFirstOrThrow: jest.fn().mockResolvedValue({ fundExecutionId: "fund", reason: "款项归类" }) },
      fundExecution: { findUniqueOrThrow: jest.fn().mockResolvedValue({ amountCents: 500n, direction: "inflow", occurredAt: new Date("2026-10-20") }) } };
    await expect(additionalApprovalFacts(tx as never, "fund_execution_case", "case", [])).rejects.toThrow("审批实例证据缺失");
    await additionalApprovalFacts(tx as never, "fund_execution_case", "case", [], "approval-current");
    expect(tx.fundExecutionCase.findFirstOrThrow).toHaveBeenCalledWith(expect.objectContaining({ where: { caseKey: "case", approvalInstanceId: "approval-current" } }));
  });
});


describe("new main approval PDF coverage", () => {
  it.each([
    ["company_transfer", "companyTransfer", "approved"],
    ["contract_economic_review", "contractEconomicReview", "confirmed"],
    ["contract_bank_verification", "contractBankVerificationRequest", "confirmed"],
    ["contract_proxy_execution", "contractProxyExecution", "confirmed"],
    ["upward_contract_amount_revision", "upwardContractAmountRevision", "confirmed"],
    ["upward_receipt_match", "upwardReceiptMatch", "confirmed"]
  ])("requires current final source and frozen form for %s", async (businessType, model, status) => {
    const read = jest.fn().mockResolvedValue({ status });
    const tx = { [model]: { findUnique: read } };
    await expect(additionalApprovalFacts(tx as never, businessType, "source", logs)).resolves.toEqual(form);
    read.mockResolvedValue({ status: "returned" });
    await expect(additionalApprovalFacts(tx as never, businessType, "source", logs)).rejects.toThrow("已失效");
    read.mockResolvedValue({ status });
    await expect(additionalApprovalFacts(tx as never, businessType, "source", [])).rejects.toThrow("快照");
  });

  it("includes payer, payee, bank name, and bank account in temporary_contract_advance facts", async () => {
    const tx = {
      temporaryContractAdvance: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: "adv-1",
          code: "ZFK-2026-001",
          projectId: "proj-1",
          applicantUserId: "user-1",
          payerCompanyNameSnapshot: "四川建工有限公司",
          payeeNameSnapshot: "成都钢材供应公司",
          payeeBankName: "中国银行成都分行",
          payeeBankAccount: "6216610000123456",
          expectedContractSummary: "主体钢筋集中采购",
          urgencyReason: "工期紧迫需先锁定钢材",
          expectedSignDate: new Date("2026-12-31T00:00:00.000Z"),
          requestedAmountCents: 15_000_000n,
          approvedAmountCents: null
        })
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ name: "经办人王" })
      },
      project: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({ name: "高新示范项目" })
      }
    };

    const result = await additionalApprovalFacts(tx as never, "temporary_contract_advance", "adv-1", []);
    expect(result).toMatchObject({
      code: "ZFK-2026-001",
      companyName: "四川建工有限公司",
      applicantName: "经办人王"
    });
    expect(result?.summary).toEqual(
      expect.arrayContaining([
        { label: "所属项目", value: "高新示范项目" },
        { label: "付款方", value: "四川建工有限公司" },
        { label: "收款方", value: "成都钢材供应公司" },
        { label: "开户银行", value: "中国银行成都分行" },
        { label: "收款账号", value: "6216610000123456" }
      ])
    );
    expect(result?.title).toBe("待补合同暂付款审批单");
    expect(result?.summary.some((item) => item.label === "暂付款状态")).toBe(false);
  });

  it("P1-7: marks abandoned (voided approved unpaid) temporary_contract_advance prominently in title and summary", async () => {
    const tx = {
      temporaryContractAdvance: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: "adv-void-1",
          code: "ZFK-2026-002",
          status: "abandoned",
          projectId: "proj-1",
          applicantUserId: "user-1",
          payerCompanyNameSnapshot: "四川建工有限公司",
          payeeNameSnapshot: "成都钢材供应公司",
          payeeBankName: "中国银行成都分行",
          payeeBankAccount: "6216610000123456",
          expectedContractSummary: "主体钢筋集中采购",
          urgencyReason: "工期紧迫需先锁定钢材",
          expectedSignDate: new Date("2026-12-31T00:00:00.000Z"),
          requestedAmountCents: 15_000_000n,
          approvedAmountCents: 15_000_000n
        })
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ name: "经办人王" })
      },
      project: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({ name: "高新示范项目" })
      }
    };

    const result = await additionalApprovalFacts(tx as never, "temporary_contract_advance", "adv-void-1", []);
    expect(result?.title).toBe("待补合同暂付款审批单（已作废）");
    expect(result?.summary).toEqual(
      expect.arrayContaining([
        { label: "所属项目", value: "高新示范项目" },
        { label: "暂付款状态", value: "已作废（已批未付作废）" }
      ])
    );
  });
});
