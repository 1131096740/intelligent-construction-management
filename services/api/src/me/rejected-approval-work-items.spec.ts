import { rejectedApprovalCorrectionWorkItems } from "./rejected-approval-work-items";

describe("rejectedApprovalCorrectionWorkItems", () => {
  const now = new Date("2026-12-08T08:30:00.000Z");

  function makePrisma(overrides: Record<string, unknown> = {}) {
    return {
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementVersion: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
      companyTransfer: { findMany: jest.fn().mockResolvedValue([]) },
      fundExecutionCase: { findMany: jest.fn().mockResolvedValue([]) },
      ...overrides
    };
  }

  it("为费用报销、合同、付款等各类最新被驳回单据产出置顶红色待办，并带驳回人与驳回意见", async () => {
    const expenseRound = {
      id: "round-exp-1",
      applicantUserId: "user-applicant",
      flowType: "expense_claim.approve",
      businessType: "expense_claim",
      businessId: "claim-1",
      status: "returned",
      currentNodeIndex: 2,
      frozenNodes: [
        { name: "综合部主管", roleKeys: ["comprehensive_director"] },
        { name: "项目经理", roleKeys: ["project_manager"] },
        { name: "财务主管", roleKeys: ["finance_director"] }
      ],
      createdAt: new Date("2026-12-08T06:23:00.000Z"),
      updatedAt: new Date("2026-12-08T07:56:00.000Z")
    };
    const contractRound = {
      id: "round-con-1",
      applicantUserId: "user-applicant",
      flowType: "contract.approve",
      businessType: "contract_version",
      businessId: "ver-1",
      status: "returned_to_applicant",
      currentNodeIndex: 1,
      frozenNodes: [
        { name: "合同部主管", roleKeys: ["contract_director"] },
        { name: "董事长/总经理", roleKeys: ["chairman", "general_manager"] }
      ],
      createdAt: new Date("2026-12-08T05:00:00.000Z"),
      updatedAt: new Date("2026-12-08T07:10:00.000Z")
    };
    const paymentRound = {
      id: "round-pay-1",
      applicantUserId: "user-applicant",
      flowType: "payment.approve",
      businessType: "payment_request",
      businessId: "pay-1",
      status: "rejected",
      currentNodeIndex: 0,
      frozenNodes: [{ name: "财务主管", roleKeys: ["finance_director"] }],
      createdAt: new Date("2026-12-08T04:00:00.000Z"),
      updatedAt: new Date("2026-12-08T06:00:00.000Z")
    };

    const prisma = makePrisma({
      approvalInstance: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([expenseRound, contractRound, paymentRound])
          .mockResolvedValueOnce([expenseRound, contractRound, paymentRound])
      },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "log-exp",
            approvalInstanceId: "round-exp-1",
            actorUserId: "user-finance",
            approvedRoleKey: "finance_director",
            action: "return_to_applicant",
            comment: "发票和报销金额不匹配，重新填，",
            metadata: null,
            createdAt: new Date("2026-12-08T07:56:21.000Z")
          },
          {
            id: "log-con",
            approvalInstanceId: "round-con-1",
            actorUserId: "user-chairman",
            approvedRoleKey: "chairman",
            action: "return_to_applicant",
            comment: "付款条款比例需调整",
            metadata: null,
            createdAt: new Date("2026-12-08T07:10:00.000Z")
          },
          {
            id: "log-pay",
            approvalInstanceId: "round-pay-1",
            actorUserId: "user-finance",
            approvedRoleKey: "finance_director",
            action: "reject",
            comment: "收款账号核对不通过",
            metadata: null,
            createdAt: new Date("2026-12-08T06:00:00.000Z")
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "user-finance", name: "桂丽" },
          { id: "user-chairman", name: "杨济旭" }
        ])
      },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "claim-1",
            code: "BX-20261208-002",
            claimType: "reimbursement",
            status: "draft",
            projectId: "proj-1",
            reason: "一标零星材料",
            handledByUserId: "user-applicant",
            applicantUserId: "user-applicant",
            requestedAmountCents: 30800n
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "ver-1", contractId: "con-1", status: "draft", amountCents: 1200000n }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "con-1", projectId: "proj-1", code: "HT-2026-001", temporaryCode: null, name: "混凝土采购合同" }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pay-1",
            code: "FK-2026-009",
            projectId: "proj-1",
            contractId: "con-1",
            status: "rejected",
            requestedAmountCents: 500000n
          }
        ])
      }
    });

    const items = await rejectedApprovalCorrectionWorkItems(
      prisma as never,
      "user-applicant",
      new Map([["proj-1", "草海一标"]]),
      now
    );

    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      id: "rejected-approval:round-exp-1",
      type: "draft",
      actionGroup: "supplement",
      tone: "danger",
      businessCode: "BX-20261208-002",
      title: "【已驳回】费用报销：一标零星材料",
      currentNode: "财务主管·桂丽已驳回：发票和报销金额不匹配，重新填，",
      targetPath: "/费用与报销/claim-1"
    });
    expect(items[1]).toMatchObject({
      id: "rejected-approval:round-con-1",
      tone: "danger",
      businessCode: "HT-2026-001",
      currentNode: "董事长/总经理·杨济旭已驳回：付款条款比例需调整",
      targetPath: "/合同管理/HT-2026-001"
    });
    expect(items[2]).toMatchObject({
      id: "rejected-approval:round-pay-1",
      tone: "danger",
      businessCode: "FK-2026-009",
      currentNode: "财务主管·桂丽已驳回：收款账号核对不通过",
      targetPath: "/付款管理/FK-2026-009"
    });
  });

  it("申请人重新提交产生新一轮审批后，旧驳回待办立即自动消失", async () => {
    const oldRejected = {
      id: "round-old",
      applicantUserId: "user-applicant",
      flowType: "expense_claim.approve",
      businessType: "expense_claim",
      businessId: "claim-1",
      status: "returned",
      currentNodeIndex: 2,
      frozenNodes: [],
      createdAt: new Date("2026-12-08T06:00:00.000Z"),
      updatedAt: new Date("2026-12-08T07:00:00.000Z")
    };
    const newerActive = {
      id: "round-new",
      flowType: "expense_claim.approve",
      businessType: "expense_claim",
      businessId: "claim-1",
      createdAt: new Date("2026-12-08T08:00:00.000Z")
    };
    const prisma = makePrisma({
      approvalInstance: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([oldRejected])
          .mockResolvedValueOnce([newerActive, oldRejected])
      }
    });

    const items = await rejectedApprovalCorrectionWorkItems(
      prisma as never,
      "user-applicant",
      new Map(),
      now
    );

    expect(items).toEqual([]);
  });

  it("覆盖新增的 9 类 ApprovalInstance 驳回待修改单据", async () => {
    const mkRound = (id: string, businessType: string, businessId: string, minutesAgo: number) => ({
      id,
      applicantUserId: "user-applicant",
      flowType: `${businessType}.approve`,
      businessType,
      businessId,
      status: "rejected",
      currentNodeIndex: 0,
      frozenNodes: [{ name: "审核节点", roleKeys: ["finance_director"] }],
      createdAt: new Date(now.getTime() - (minutesAgo + 10) * 60_000),
      updatedAt: new Date(now.getTime() - minutesAgo * 60_000)
    });
    const rounds = [
      mkRound("r-ext", "external_contract_application", "ext-1", 10),
      mkRound("r-tca", "temporary_contract_advance", "tca-1", 20),
      mkRound("r-tcc", "temporary_contract_advance_expense_conversion", "tcc-1", 30),
      mkRound("r-cwc", "contract_work_completion", "cwc-1", 40),
      mkRound("r-rpr", "registered_principal_return", "rpr-1", 70),
      mkRound("r-fbr", "fund_account_balance_registration", "fbr-1", 80),
      mkRound("r-ol", "outbound_loan", "ol-1", 100)
    ];

    const prisma = makePrisma({
      approvalInstance: {
        findMany: jest.fn().mockResolvedValueOnce(rounds).mockResolvedValueOnce(rounds)
      },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue(
          rounds.map((r) => ({
            id: `log-${r.id}`,
            approvalInstanceId: r.id,
            actorUserId: "user-reviewer",
            approvedRoleKey: "finance_director",
            action: "reject",
            comment: "资料不全",
            metadata: {},
            createdAt: r.updatedAt
          }))
        )
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "user-reviewer", name: "审核人" }])
      },
      externalContractApplication: {
        findMany: jest.fn().mockResolvedValue([
          { id: "ext-1", projectId: "proj-1", applicationCode: "EXT-1", applicationType: "outside", contractName: "表外合同1", counterpartyName: "乙", amountCents: 10000n, status: "returned_for_revision" }
        ])
      },
      temporaryContractAdvance: {
        findMany: jest.fn().mockResolvedValue([
          { id: "tca-1", code: "ZF-1", projectId: "proj-1", payeeNameSnapshot: "收款方A", expectedContractSummary: "拟签合同", requestedAmountCents: 20000n, status: "returned_for_revision" }
        ])
      },
      temporaryContractAdvanceExpenseConversion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "tcc-1", code: "ZFY-1", amountCents: 15000n, status: "rejected", advance: { id: "tca-1", projectId: "proj-1", code: "ZF-1", payeeNameSnapshot: "收款方A" } }
        ])
      },
      contractWorkCompletion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "cwc-1", contractVersionId: "cv-1", work: "一期完工", amountYuan: { toFixed: () => "500.00" }, status: "rejected" }
        ])
      },
      contractVersion: {
        findMany: jest.fn()
          .mockResolvedValueOnce([{ id: "cv-1", contractId: "c-1" }])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-1", projectId: "proj-1", code: "HT-1", temporaryCode: null, name: "主合同" }
        ])
      },
      projectSettlementExceptionQuota: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pseq-1", projectId: "proj-1", amountCents: 120000n, reason: "例外额度申请", status: "rejected" }
        ])
      },
      registeredPrincipalReturnApplication: {
        findMany: jest.fn().mockResolvedValue([
          { id: "rpr-1", projectId: "proj-1", contributorName: "出资人甲", requestedYuan: { toFixed: () => "1000.0000" }, status: "rejected" }
        ])
      },
      fundAccountBalanceRegistration: {
        findMany: jest.fn().mockResolvedValue([
          { id: "fbr-1", balanceYuan: { toFixed: () => "2000.0000" }, reason: "余额更正", status: "returned" }
        ])
      },
      outboundLoan: {
        findMany: jest.fn().mockResolvedValue([
          { id: "ol-1", code: "DWJ-20261215-001", status: "rejected", borrowerNameSnapshot: "赵包工头", projectId: "proj-1", projectNameSnapshot: "一号项目", amountYuan: { toFixed: () => "20000.0000" } }
        ])
      }
    });

    const items = await rejectedApprovalCorrectionWorkItems(
      prisma as never,
      "user-applicant",
      new Map([["proj-1", "一号项目"]]),
      now
    );

    expect(items.map((item) => item.businessType)).toEqual([
      "external_contract_application",
      "temporary_contract_advance",
      "temporary_contract_advance_expense_conversion",
      "contract_work_completion",
      "registered_principal_return",
      "fund_account_balance_registration",
      "outbound_loan"
    ]);
    expect(items.find((item) => item.businessType === "outbound_loan")?.targetPath).toBe("/借款总台账/对外出借/ol-1");
    expect(items.every((item) => item.actionGroup === "supplement" && item.tone === "danger")).toBe(true);
    expect(items.every((item) => typeof item.submittedAt === "string" && item.submittedAt.length > 0)).toBe(true);
  });

  it("populates submittedAt, summary, payeeName, applicantName and handlerName (including expense proxy) for rejected correction work items", async () => {
    const submittedAt = new Date("2026-12-01T02:00:00.000Z");
    const prisma = makePrisma({
      approvalInstance: {
        findMany: jest.fn()
          .mockResolvedValueOnce([
            {
              id: "round-exp-proxy",
              applicantUserId: "user-proxy",
              flowType: "expense_claim.approve",
              businessType: "expense_claim",
              businessId: "exp-proxy-1",
              status: "rejected",
              currentNodeIndex: 0,
              frozenNodes: [{ name: "财务审批", roleKeys: ["finance_director"] }],
              createdAt: submittedAt,
              updatedAt: new Date("2026-12-02T03:00:00.000Z")
            },
            {
              id: "round-pay-1",
              applicantUserId: "user-proxy",
              flowType: "payment.approve",
              businessType: "payment_request",
              businessId: "pay-rej-1",
              status: "rejected",
              currentNodeIndex: 0,
              frozenNodes: [{ name: "董事长审批", roleKeys: ["chairman"] }],
              createdAt: submittedAt,
              updatedAt: new Date("2026-12-02T04:00:00.000Z")
            }
          ])
          .mockResolvedValueOnce([
            { id: "round-exp-proxy", flowType: "expense_claim.approve", businessType: "expense_claim", businessId: "exp-proxy-1", createdAt: submittedAt },
            { id: "round-pay-1", flowType: "payment.approve", businessType: "payment_request", businessId: "pay-rej-1", createdAt: submittedAt }
          ])
      },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "log-1",
            approvalInstanceId: "round-exp-proxy",
            actorUserId: "user-reviewer",
            approvedRoleKey: "finance_director",
            action: "reject",
            comment: "发票抬头有误",
            metadata: null,
            createdAt: new Date("2026-12-02T03:00:00.000Z")
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "user-reviewer", name: "财务主管" },
          { id: "user-proxy", name: "代填经办人李四" }
        ])
      },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "exp-proxy-1",
            code: "FY-REJ-1",
            claimType: "reimbursement",
            status: "draft",
            projectId: "proj-1",
            reason: "现场设备维修费",
            handledByUserId: "user-proxy",
            handledByNameSnapshot: "代填经办人李四",
            applicantUserId: "user-real-applicant",
            applicantNameSnapshot: "报销人张三",
            paymentSubject: "company",
            paymentSubjectNameSnapshot: "云南建工总公司",
            loanFundingChannel: null,
            companyEntityNameSnapshot: "云南建工总公司",
            payeeNameSnapshot: "收款人张三",
            submittedAt,
            createdAt: submittedAt,
            requestedAmountCents: 18000n,
            voidedAt: null
          }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pay-rej-1",
            code: "FK-REJ-1",
            projectId: "proj-1",
            contractId: "c-rej-1",
            affiliateContractFactId: null,
            paymentMatter: "主体结构二期款",
            amountCalculationExplanation: null,
            status: "draft",
            requestedAmountCents: 200000n
          }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-rej-1",
            projectId: "proj-1",
            code: "HT-REJ-1",
            temporaryCode: null,
            name: "主楼劳务合同",
            companyEntityName: "云南建工总公司",
            counterparty: "丙劳务公司"
          }
        ])
      }
    });

    const items = await rejectedApprovalCorrectionWorkItems(
      prisma as never,
      "user-proxy",
      new Map([["proj-1", "一号项目"]]),
      now
    );

    expect(items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          businessType: "expense_claim",
          submittedAt: submittedAt.toISOString(),
          summary: "现场设备维修费",
          payerName: "云南建工总公司",
          payeeName: "收款人张三",
          applicantName: "报销人张三",
          handlerName: "代填经办人李四"
        }),
        expect.objectContaining({
          businessType: "payment_request",
          submittedAt: submittedAt.toISOString(),
          summary: "主楼劳务合同 · 主体结构二期款",
          payerName: "云南建工总公司",
          payeeName: "丙劳务公司",
          applicantName: "代填经办人李四",
          handlerName: "代填经办人李四"
        })
      ])
    );
  });

  it("retains approval_rejected contract/settlement/payment and sets canResubmit=false for rejected outbound_loan_write_off (true only for draft)", async () => {
    const mkRound = (
      id: string,
      businessType: string,
      businessId: string,
      status: string,
      minutesAgo: number
    ) => ({
      id,
      applicantUserId: "user-applicant",
      flowType: `${businessType}.approve`,
      businessType,
      businessId,
      status,
      currentNodeIndex: 0,
      frozenNodes: [{ name: "财务主管", roleKeys: ["finance_director"] }],
      createdAt: new Date(now.getTime() - (minutesAgo + 15) * 60_000),
      updatedAt: new Date(now.getTime() - minutesAgo * 60_000)
    });

    const rounds = [
      mkRound("r-cv-ar", "contract_version", "cv-ar-1", "rejected", 10),
      mkRound("r-st-ar", "settlement", "st-ar-1", "rejected", 20),
      mkRound("r-pr-ar", "payment_request", "pr-ar-1", "rejected", 30),
      mkRound("r-wo-rej", "outbound_loan_write_off", "wo-rej-1", "rejected", 50),
      mkRound("r-wo-draft", "outbound_loan_write_off", "wo-draft-1", "returned", 60)
    ];

    const contractVersionFindMany = jest.fn().mockResolvedValue([
      {
        id: "cv-ar-1",
        contractId: "con-ar-1",
        status: "approval_rejected",
        amountCents: 100_000n,
        signingSubjectType: "our_company",
        companyEntityNameSnapshot: "甲建工有限公司",
        affiliateNameSnapshot: null
      }
    ]);
    const settlementFindMany = jest.fn().mockResolvedValue([
      {
        id: "st-ar-1",
        code: "JS-AR-001",
        projectId: "proj-1",
        contractId: "con-ar-1",
        periodLabel: "2026年12月第1期",
        status: "approval_rejected",
        amountCents: 80_000n
      }
    ]);
    const paymentRequestFindMany = jest.fn().mockResolvedValue([
      {
        id: "pr-ar-1",
        code: "FK-AR-001",
        projectId: "proj-1",
        contractId: "con-ar-1",
        affiliateContractFactId: null,
        paymentMatter: "进度款",
        amountCalculationExplanation: null,
        status: "approval_rejected",
        requestedAmountCents: 50_000n
      }
    ]);

    const prisma = makePrisma({
      approvalInstance: {
        findMany: jest.fn().mockResolvedValueOnce(rounds).mockResolvedValueOnce(rounds)
      },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue(
          rounds.map((r) => ({
            id: `log-${r.id}`,
            approvalInstanceId: r.id,
            actorUserId: "user-reviewer",
            approvedRoleKey: "finance_director",
            action: r.status === "returned_to_applicant" ? "return_to_applicant" : "reject",
            comment: "需修改补充",
            metadata: {},
            createdAt: r.updatedAt
          }))
        )
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "user-reviewer", name: "财务主管" }])
      },
      contractVersion: { findMany: contractVersionFindMany },
      settlement: { findMany: settlementFindMany },
      paymentRequest: { findMany: paymentRequestFindMany },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "con-ar-1",
            projectId: "proj-1",
            code: "HT-AR-001",
            temporaryCode: null,
            name: "测试分包合同",
            companyEntityName: "甲建工有限公司",
            counterparty: "乙分包公司"
          }
        ])
      },
      outboundLoanWriteOff: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "wo-rej-1",
            code: "HZHX-20261228-001",
            status: "rejected",
            borrowerNameSnapshot: "王五",
            fundingChannel: "public_cash",
            sourceCompanyEntity: null,
            projectId: "proj-1",
            projectNameSnapshot: "一号项目",
            amountYuan: { toFixed: () => "1000.0000" }
          },
          {
            id: "wo-draft-1",
            code: "HZHX-20261228-002",
            status: "draft",
            borrowerNameSnapshot: "赵六",
            fundingChannel: "public_cash",
            sourceCompanyEntity: null,
            projectId: "proj-1",
            projectNameSnapshot: "一号项目",
            amountYuan: { toFixed: () => "2000.0000" }
          }
        ])
      }
    });

    const items = await rejectedApprovalCorrectionWorkItems(
      prisma as never,
      "user-applicant",
      new Map([["proj-1", "一号项目"]]),
      now
    );

    expect(contractVersionFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: { in: ["draft", "rejected", "approval_rejected"] } })
      })
    );
    expect(settlementFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: { in: ["draft", "rejected", "approval_rejected"] } })
      })
    );
    expect(paymentRequestFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: { in: ["draft", "rejected", "approval_rejected"] } })
      })
    );

    expect(items.map((item) => item.businessType)).toEqual([
      "contract_version",
      "settlement",
      "payment_request",
      "outbound_loan_write_off",
      "outbound_loan_write_off"
    ]);
    expect(items.find((i) => i.businessType === "contract_version")?.nextAction).toBe("查看驳回意见");
    expect(items.find((i) => i.businessType === "settlement")?.nextAction).toBe("查看驳回意见");
    expect(items.find((i) => i.businessType === "payment_request")?.nextAction).toBe("查看驳回意见并修改重提");
    expect(items.find((i) => i.businessId === "wo-rej-1")?.nextAction).toBe("查看驳回意见");
    expect(items.find((i) => i.businessId === "wo-draft-1")?.nextAction).toBe("查看驳回意见并修改重提");
  });

  it("无正式合同编号（仅有 temporaryCode）的 contract_version 与 contract_work_completion 驳回待办回退到 contract.id 防止 404", async () => {
    const now = new Date("2026-12-29T08:00:00.000Z");
    const rounds = [
      {
        id: "round-ver-nocode",
        applicantUserId: "user-applicant",
        flowType: "contract.approve",
        businessType: "contract_version",
        businessId: "cv-nocode",
        status: "rejected",
        currentNodeIndex: 0,
        frozenNodes: [{ name: "项目经理" }],
        createdAt: new Date("2026-12-29T06:00:00.000Z"),
        updatedAt: new Date("2026-12-29T07:00:00.000Z")
      },
      {
        id: "round-cwc-nocode",
        applicantUserId: "user-applicant",
        flowType: "contract_work_completion.approve",
        businessType: "contract_work_completion",
        businessId: "cwc-nocode",
        status: "returned",
        currentNodeIndex: 0,
        frozenNodes: [{ name: "项目经理" }],
        createdAt: new Date("2026-12-29T06:10:00.000Z"),
        updatedAt: new Date("2026-12-29T07:10:00.000Z")
      }
    ];
    const prisma = makePrisma({
      approvalInstance: {
        findMany: jest.fn().mockResolvedValueOnce(rounds).mockResolvedValueOnce(rounds)
      },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "user-applicant", name: "经办人" }])
      },
      contractVersion: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: "cv-nocode",
              contractId: "con-nocode-1",
              status: "draft",
              amountCents: 100000n,
              signingSubjectType: "our_company",
              companyEntityNameSnapshot: "甲公司",
              affiliateNameSnapshot: null
            }
          ])
          .mockResolvedValueOnce([
            {
              id: "cv-nocode-2",
              contractId: "con-nocode-2"
            }
          ])
      },
      contractWorkCompletion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cwc-nocode",
            contractVersionId: "cv-nocode-2",
            work: "一期土方",
            amountYuan: { toFixed: () => "5000.00" },
            status: "returned"
          }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "con-nocode-1",
            projectId: "proj-1",
            code: null,
            temporaryCode: "TMP-2026-001",
            name: "未编号草稿合同",
            companyEntityName: "甲公司",
            counterparty: "乙供应商"
          },
          {
            id: "con-nocode-2",
            projectId: "proj-1",
            code: null,
            temporaryCode: "TMP-2026-002",
            name: "未编号履约合同",
            companyEntityName: "甲公司",
            counterparty: "丙班组"
          }
        ])
      }
    });

    const items = await rejectedApprovalCorrectionWorkItems(
      prisma as never,
      "user-applicant",
      new Map([["proj-1", "一号项目"]]),
      now
    );

    const versionItem = items.find((item) => item.businessType === "contract_version");
    const completionItem = items.find((item) => item.businessType === "contract_work_completion");
    expect(versionItem).toMatchObject({
      businessCode: "TMP-2026-001",
      targetPath: "/合同管理/con-nocode-1"
    });
    expect(completionItem).toMatchObject({
      businessCode: "TMP-2026-002",
      targetPath: "/合同管理/con-nocode-2"
    });
  });
});
