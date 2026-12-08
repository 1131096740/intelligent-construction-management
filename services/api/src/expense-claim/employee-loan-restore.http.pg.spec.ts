import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { hash } from "bcryptjs";
import { createHash, randomUUID } from "node:crypto";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { PrismaService } from "../database/prisma.service";
import { createApiValidationPipe } from "../validation/api-validation";

const enabled = process.env.EMPLOYEE_LOAN_RESTORE_PG16_RUN === "1";

describe("暂支备用金 / 员工借款全链路真实 HTTP 与 PostgreSQL 16 T1 验证", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let baseUrl: string;
  let password: string;
  let projectAId: string;
  let companyAId: string;
  let employeeId: string;
  let employeeToken: string;
  let compDirectorId: string;
  let compDirectorToken: string;
  let projectManagerToken: string;
  let financeDirectorToken: string;
  let financeStaffToken: string;
  let chairmanToken: string;

  beforeAll(async () => {
    if (!enabled) return;
    const url = new URL(process.env.DATABASE_URL ?? "");
    if (process.env.NODE_ENV === "production" || url.hostname !== "127.0.0.1") {
      throw new Error("T1 隔离验证仅允许连接本机 127.0.0.1 一次性 PostgreSQL 16 容器");
    }

    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication({ logger: false });
    app.getHttpAdapter().getInstance().set("json replacer", apiJsonReplacer);
    app.useGlobalPipes(createApiValidationPipe());
    await app.listen(0, "127.0.0.1");
    baseUrl = await app.getUrl();
    prisma = app.get(PrismaService);

    password = `Test-${randomUUID()}`;
    const passwordHash = await hash(password, 4);
    const suffix = randomUUID().slice(0, 8);

    const project = await prisma.project.create({
      data: { code: `LOAN-PG-${suffix}`, name: "暂支T1验证项目A" }
    });
    projectAId = project.id;

    const company = await prisma.companyEntity.create({
      data: { name: "暂支T1验证公司A", dataStatus: "complete", isActive: true }
    });
    companyAId = company.id;
    const companyVersion = await prisma.companyEntityVersion.create({
      data: {
        companyEntityId: companyAId,
        versionNo: 1,
        name: company.name,
        isActive: true,
        action: "create"
      }
    });

    const createActor = async (name: string, role: string, projectScoped = false) => {
      const phone = `139${Math.floor(10000000 + Math.random() * 89999999)}`;
      const user = await prisma.user.create({
        data: { name, phone, passwordHash, mustChangePassword: false, isActive: true }
      });
      const position = await prisma.position.upsert({
        where: { key: role },
        create: { key: role, name: role },
        update: {}
      });
      await prisma.userPosition.create({
        data: {
          userId: user.id,
          positionId: position.id,
          projectId: projectScoped ? projectAId : null
        }
      });
      const loginRes = await fetch(`${baseUrl}/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ phone, password })
      });
      expect(loginRes.status).toBe(201);
      const session = (await loginRes.json()) as { tokens: { accessToken: string } };
      if (["comprehensive_director", "project_manager", "finance_director", "chairman"].includes(role)) {
        const sigForm = new FormData();
        sigForm.append(
          "file",
          new Blob(
            [
              Buffer.from(
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=",
                "base64"
              )
            ],
            { type: "image/png" }
          ),
          `sig-${role}.png`
        );
        const sigRes = await fetch(`${baseUrl}/me/signature/canvas`, {
          method: "POST",
          headers: { authorization: `Bearer ${session.tokens.accessToken}` },
          body: sigForm
        });
        expect(sigRes.status).toBe(201);
      }
      return { userId: user.id, token: session.tokens.accessToken };
    };

    const emp = await createActor("借款员工张三", "employee", true);
    employeeId = emp.userId;
    employeeToken = emp.token;

    const comp = await createActor("综合部主管李四", "comprehensive_director", false);
    compDirectorId = comp.userId;
    compDirectorToken = comp.token;

    const pm = await createActor("项目经理王五", "project_manager", true);
    projectManagerToken = pm.token;

    const fd = await createActor("财务主管赵六", "finance_director", false);
    financeDirectorToken = fd.token;

    const fs = await createActor("出纳钱七", "finance_staff", false);
    financeStaffToken = fs.token;

    const chair = await createActor("董事长孙八", "chairman", false);
    chairmanToken = chair.token;

    await prisma.projectParticipatingCompany.create({
      data: {
        projectId: projectAId,
        companyEntityId: companyAId,
        companyEntityVersionId: companyVersion.id,
        companyNameSnapshot: company.name,
        effectiveFrom: new Date("2026-01-01"),
        changeReason: "T1验证参与公司初始化",
        addedByUserId: compDirectorId
      }
    });

    // Seed construction enterprise affiliate for project A so operating ledger / forms have complete project master data
    const party = await prisma.businessParty.create({
      data: {
        name: "T1施工企业",
        normalizedName: `t1-builder-${suffix}`,
        unifiedSocialCreditCode: `91310000T1${suffix.toUpperCase()}`,
        createdByUserId: employeeId
      }
    });
    const partyVer = await prisma.businessPartyVersion.create({
      data: {
        businessPartyId: party.id,
        versionNo: 1,
        snapshot: { name: party.name, unifiedSocialCreditCode: party.unifiedSocialCreditCode },
        createdByUserId: employeeId
      }
    });
    await prisma.projectAffiliateAssignment.create({
      data: {
        projectId: projectAId,
        businessPartyId: party.id,
        businessPartyVersionId: partyVer.id,
        affiliateNameSnapshot: party.name,
        affiliateCreditCodeSnapshot: party.unifiedSocialCreditCode,
        effectiveFrom: new Date("2026-01-01"),
        changeReason: "T1测试初始化",
        assignedByUserId: employeeId
      }
    });

    // Seed RegisteredFundAccount: public_cash (¥5,000, custodian = compDirectorId) & company:companyA (¥10,000 = ¥6,000 projectA + ¥4,000 company_daily)
    const cashAcc = await prisma.registeredFundAccount.create({
      data: { scopeKey: "public_cash", kind: "public_cash", companyEntityId: null }
    });
    await prisma.publicCashCustody.create({
      data: {
        accountId: cashAcc.id,
        currentCustodianId: compDirectorId,
        initialCustodianId: compDirectorId,
        initialIdempotencyKey: `cash-custody-${suffix}`,
        initialRevision: 1
      }
    });
    await prisma.$transaction(async (tx) => {
      const cashReg = await tx.fundAccountBalanceRegistration.create({
        data: {
          accountId: cashAcc.id,
          version: 1,
          kind: "opening",
          status: "confirmed",
          balanceYuan: "5000.0000",
          asOfDate: "2026-12-01",
          evidenceReference: "CASH-OPEN-1",
          reconciliationNote: "公共现金期初盘点",
          reason: "期初建账",
          idempotencyKey: `cash-open-${suffix}`,
          payloadFingerprint: createHash("sha256").update(`cash-open-${suffix}`).digest("hex"),
          createdByUserId: compDirectorId,
          confirmedByUserId: compDirectorId,
          confirmedAt: new Date("2026-12-01T08:00:00Z")
        }
      });
      await tx.fundAccountSourceBatch.create({
        data: {
          registrationId: cashReg.id,
          lineNo: 1,
          sourceStatus: "known",
          sourceName: "现金储备池",
          projectStatus: "pending",
          projectId: null,
          amountYuan: "5000.0000"
        }
      });
    });

    const companyAcc = await prisma.registeredFundAccount.create({
      data: { scopeKey: `company:${companyAId}`, kind: "company", companyEntityId: companyAId }
    });
    await prisma.$transaction(async (tx) => {
      const compReg = await tx.fundAccountBalanceRegistration.create({
        data: {
          accountId: companyAcc.id,
          version: 1,
          kind: "opening",
          status: "confirmed",
          balanceYuan: "10000.0000",
          asOfDate: "2026-12-01",
          evidenceReference: "COMP-OPEN-1",
          reconciliationNote: "公司银行对账单期初",
          reason: "期初建账",
          idempotencyKey: `comp-open-${suffix}`,
          payloadFingerprint: createHash("sha256").update(`comp-open-${suffix}`).digest("hex"),
          createdByUserId: compDirectorId,
          confirmedByUserId: compDirectorId,
          confirmedAt: new Date("2026-12-01T08:00:00Z")
        }
      });
      await tx.fundAccountSourceBatch.createMany({
        data: [
          {
            registrationId: compReg.id,
            lineNo: 1,
            sourceStatus: "known",
            sourceName: "项目A专款",
            projectStatus: "project",
            projectId: projectAId,
            amountYuan: "6000.0000"
          },
          {
            registrationId: compReg.id,
            lineNo: 2,
            sourceStatus: "known",
            sourceName: "公司日常池",
            projectStatus: "company_daily",
            projectId: null,
            amountYuan: "4000.0000"
          }
        ]
      });
    });
  }, 90_000);

  afterAll(async () => {
    if (app) await app.close();
  });

  async function api(
    path: string,
    token: string,
    method: "GET" | "POST" | "PATCH" = "GET",
    body?: unknown
  ) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {})
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = { raw: text };
    }
    return { status: res.status, body: json };
  }

  async function uploadVoucher(path: string, token: string, filename: string) {
    const form = new FormData();
    form.append("file", new Blob(["%PDF-1.4\n%synthetic\n"], { type: "application/pdf" }), filename);
    const res = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: form
    });
    expect(res.status).toBe(201);
    return (await res.json()) as { id: string };
  }

  async function approveAllParallel(claimId: string, reviewerTokens: string[]) {
    for (const token of reviewerTokens) {
      const detail = await api(`/expense-claims/${claimId}`, token);
      expect(detail.status).toBe(200);
      const approval = detail.body.approval as {
        approvalInstanceId: string;
        actionableDuties: Array<{ index: number; name: string }>;
      };
      expect(approval.actionableDuties.length).toBe(1);
      const approveRes = await api(`/expense-claims/${claimId}/approval`, token, "POST", {
        decision: "approve",
        approvalInstanceId: approval.approvalInstanceId,
        approvalDutyIndex: approval.actionableDuties[0]!.index
      });
      expect(approveRes.status).toBe(201);
    }
  }

  async function latestConfirmedAccount(scopeKey: string) {
    const acc = await prisma.registeredFundAccount.findUniqueOrThrow({ where: { scopeKey } });
    return prisma.fundAccountBalanceRegistration.findFirstOrThrow({
      where: { accountId: acc.id, status: "confirmed" },
      orderBy: { version: "desc" },
      include: { sources: { orderBy: { lineNo: "asc" } } }
    });
  }

  (enabled ? it : it.skip)("1. 数据库 CHECK 约束：暂支允许免填使用单位，非暂支报销/零星费用仍强制使用单位", async () => {
    await expect(
      prisma.expenseClaim.create({
        data: {
          code: `CHECK-FAIL-${randomUUID().slice(0, 6)}`,
          claimType: "reimbursement",
          status: "draft",
          companyEntityId: null,
          companyEntityNameSnapshot: null,
          applicantUserId: employeeId,
          applicantNameSnapshot: "张三",
          handledByUserId: employeeId,
          handledByNameSnapshot: "张三",
          reason: "非法无单位报销",
          requestedAmountCents: 1000n,
          companyPayableAmountCents: 1000n
        }
      })
    ).rejects.toThrow(/ExpenseClaim_company_entity_required_check/u);
  });

  (enabled ? it : it.skip)("2. 项目暂支（现金放款）+ 无项目暂支（公司放款）全链路审批、改渠、防挪用、跨渠道退还、报销冲账与冲销", async () => {
    // === A. 无项目暂支备用金（无 companyEntityId，无 projectId，公司渠道，¥1,500）===
    const nonProjCreate = await api("/expense-claims", employeeToken, "POST", {
      claimType: "loan",
      loanFundingChannel: "company",
      applicantUserId: employeeId,
      reason: "公司日常差旅暂支",
      requestedAmountCents: "150000",
      loanExpectedClearanceOn: "2026-12-31"
    });
    expect(nonProjCreate.status).toBe(201);
    const nonProjId = String(nonProjCreate.body.id);

    // 提交审批 → 无项目暂支只有 3 个并联职责（不含项目经理）
    expect((await api(`/expense-claims/${nonProjId}/submission`, employeeToken, "POST", {})).status).toBe(201);
    const pmAttempt = await api(`/expense-claims/${nonProjId}`, projectManagerToken);
    expect(pmAttempt.status).toBe(404); // 项目经理无权查看/审批无项目暂支

    await approveAllParallel(nonProjId, [compDirectorToken, financeDirectorToken, chairmanToken]);
    const nonProjApproved = await api(`/expense-claims/${nonProjId}`, employeeToken);
    expect(nonProjApproved.body).toMatchObject({
      status: "approved_pending_disbursement",
      loanFundingChannel: "company",
      companyEntityNameSnapshot: null
    });

    // 留痕改换渠道：财务主管 company -> public_cash，综合部主管再改回 company；普通员工被拒
    expect(
      (
        await api(`/expense-claims/${nonProjId}/loan-funding-channel`, employeeToken, "POST", {
          fundingChannel: "public_cash",
          reason: "越权改换"
        })
      ).status
    ).toBe(403);
    const switch1 = await api(`/expense-claims/${nonProjId}/loan-funding-channel`, financeDirectorToken, "POST", {
      fundingChannel: "public_cash",
      reason: "先改走现金测试"
    });
    expect(switch1.status).toBe(201);
    expect(switch1.body.loanFundingChannel).toBe("public_cash");
    const switch2 = await api(`/expense-claims/${nonProjId}/loan-funding-channel`, compDirectorToken, "POST", {
      fundingChannel: "company",
      reason: "现金不足改回公司放款"
    });
    expect(switch2.status).toBe(201);
    expect(switch2.body.loanFundingChannel).toBe("company");

    // 公司放款防挪用：无项目暂支尝试动用项目A专款 → 必须 409 拒绝
    const compReg1 = await latestConfirmedAccount(`company:${companyAId}`);
    const projectABatch = compReg1.sources.find((s) => s.projectStatus === "project")!;
    const dailyBatch = compReg1.sources.find((s) => s.projectStatus === "company_daily")!;
    const compVoucher = await uploadVoucher(
      `/expense-claims/${nonProjId}/disbursement-voucher-file-uploads`,
      financeStaffToken,
      "comp-disburse.pdf"
    );
    const earmarkedAttempt = await api(`/expense-claims/${nonProjId}/disbursements`, financeStaffToken, "POST", {
      amountCents: "150000",
      paidAt: "2026-12-08",
      paymentMethod: "银行转账",
      voucherFileId: compVoucher.id,
      confirmationPassword: password,
      registeredFunding: {
        scopeKey: `company:${companyAId}`,
        expectedRegistrationId: compReg1.id,
        sourceAllocations: [{ sourceBatchId: projectABatch.id, amountCents: "150000" }]
      }
    });
    expect(earmarkedAttempt.status).toBe(409);

    // 改用公司日常池放款 ¥1,500 → 成功且原子扣减资金账户 + 自动生成放款 PDF
    const nonProjDisburse = await api(`/expense-claims/${nonProjId}/disbursements`, financeStaffToken, "POST", {
      amountCents: "150000",
      paidAt: "2026-12-08",
      paymentMethod: "银行转账",
      voucherFileId: compVoucher.id,
      confirmationPassword: password,
      registeredFunding: {
        scopeKey: `company:${companyAId}`,
        expectedRegistrationId: compReg1.id,
        sourceAllocations: [{ sourceBatchId: dailyBatch.id, amountCents: "150000" }]
      }
    });
    expect(nonProjDisburse.status).toBe(201);
    expect(nonProjDisburse.body).toMatchObject({ status: "disbursed", fundingChannel: "company" });
    const compReg2 = await latestConfirmedAccount(`company:${companyAId}`);
    expect(compReg2.kind).toBe("employee_loan_disbursement");
    expect(compReg2.balanceYuan?.toFixed(2)).toBe("8500.00");
    expect(compReg2.asOfDate).toBe("2026-12-01");
    expect(compReg2.sources.find((s) => s.projectStatus === "project")!.amountYuan.toFixed(2)).toBe("6000.00");
    expect(compReg2.sources.find((s) => s.projectStatus === "company_daily")!.amountYuan.toFixed(2)).toBe("2500.00");

    const nonProjDetailAfterDisburse = await api(`/expense-claims/${nonProjId}`, employeeToken);
    expect(nonProjDetailAfterDisburse.body.finalPaymentPdf).toBeTruthy();

    // === B. 项目A暂支备用金（无 companyEntityId，现金放款，¥2,000）===
    const projCreate = await api("/expense-claims", employeeToken, "POST", {
      claimType: "loan",
      loanFundingChannel: "public_cash",
      projectId: projectAId,
      applicantUserId: employeeId,
      reason: "项目A现场采购备用金",
      requestedAmountCents: "200000",
      loanExpectedClearanceOn: "2026-12-31"
    });
    expect(projCreate.status).toBe(201);
    const projLoanId = String(projCreate.body.id);
    expect((await api(`/expense-claims/${projLoanId}/submission`, employeeToken, "POST", {})).status).toBe(201);

    // 驳回 → 退回草稿 → 修改金额/事由 → 重提 → 4 节点并联审批（含项目经理）通过
    const compDutyForReject = await api(`/expense-claims/${projLoanId}`, compDirectorToken);
    const rejectApproval = compDutyForReject.body.approval as {
      approvalInstanceId: string;
      actionableDuties: Array<{ index: number }>;
    };
    expect(
      (
        await api(`/expense-claims/${projLoanId}/approval`, compDirectorToken, "POST", {
          decision: "reject",
          comment: "请明确现场用途",
          approvalInstanceId: rejectApproval.approvalInstanceId,
          approvalDutyIndex: rejectApproval.actionableDuties[0]!.index
        })
      ).status
    ).toBe(201);
    const returnedLoan = await api(`/expense-claims/${projLoanId}`, employeeToken);
    expect(returnedLoan.body).toMatchObject({ status: "draft", canEditReturnedDraft: true });
    expect(
      (
        await api(`/expense-claims/${projLoanId}/draft`, employeeToken, "PATCH", {
          expectedUpdatedAt: returnedLoan.body.updatedAt,
          reason: "项目A现场零星工具与差旅备用金"
        })
      ).status
    ).toBe(200);
    expect((await api(`/expense-claims/${projLoanId}/submission`, employeeToken, "POST", {})).status).toBe(201);

    await approveAllParallel(projLoanId, [compDirectorToken, projectManagerToken, financeDirectorToken, chairmanToken]);
    expect((await api(`/expense-claims/${projLoanId}`, employeeToken)).body.status).toBe("approved_pending_disbursement");

    // 现金放款：出纳越权放现金被拒(403)，综合部主管（公共现金保管人）放款 ¥2,000 成功
    const cashReg1 = await latestConfirmedAccount("public_cash");
    const cashBatch = cashReg1.sources[0]!;
    const cashVoucher = await uploadVoucher(
      `/expense-claims/${projLoanId}/disbursement-voucher-file-uploads?scopeKey=public_cash`,
      compDirectorToken,
      "cash-disburse.pdf"
    );
    expect(
      (
        await api(`/expense-claims/${projLoanId}/disbursements`, financeStaffToken, "POST", {
          amountCents: "200000",
          paidAt: "2026-12-08",
          paymentMethod: "现金",
          voucherFileId: cashVoucher.id,
          confirmationPassword: password,
          registeredFunding: {
            scopeKey: "public_cash",
            expectedRegistrationId: cashReg1.id,
            sourceAllocations: [{ sourceBatchId: cashBatch.id, amountCents: "200000" }]
          }
        })
      ).status
    ).toBe(403);
    const cashDisburse = await api(`/expense-claims/${projLoanId}/disbursements`, compDirectorToken, "POST", {
      amountCents: "200000",
      paidAt: "2026-12-08",
      paymentMethod: "现金",
      voucherFileId: cashVoucher.id,
      confirmationPassword: password,
      registeredFunding: {
        scopeKey: "public_cash",
        expectedRegistrationId: cashReg1.id,
        sourceAllocations: [{ sourceBatchId: cashBatch.id, amountCents: "200000" }]
      }
    });
    expect(cashDisburse.status).toBe(201);
    const cashReg2 = await latestConfirmedAccount("public_cash");
    expect(cashReg2.kind).toBe("employee_loan_disbursement");
    expect(cashReg2.balanceYuan?.toFixed(2)).toBe("3000.00");

    // === C. 跨渠道一步退还余款（现金放的项目暂支，通过公司账户退回 ¥600）===
    const repayVoucher = await uploadVoucher(
      `/expense-claims/${projLoanId}/repayment-voucher-file-uploads`,
      financeStaffToken,
      "repay-to-company.pdf"
    );
    const crossRepay = await api(`/expense-claims/${projLoanId}/repayments`, financeStaffToken, "POST", {
      amountCents: "60000",
      repaidAt: "2026-12-08",
      paymentMethod: "银行转账",
      voucherFileId: repayVoucher.id,
      accountScopeKey: `company:${companyAId}`,
      expectedRegistrationId: compReg2.id,
      confirmationPassword: password,
      note: "现金暂支通过银行转账退回公司"
    });
    expect(crossRepay.status).toBe(201);
    expect(crossRepay.body).toMatchObject({ status: "confirmed", balanceAmountCents: "140000" });
    const compReg3 = await latestConfirmedAccount(`company:${companyAId}`);
    expect(compReg3.kind).toBe("employee_loan_repayment");
    expect(compReg3.balanceYuan?.toFixed(2)).toBe("9100.00");

    // === D. 部分退还后再提项目报销 ¥1,800 → 自动冲销剩余 ¥1,400（验证历史超额预留 bug 已根治），公司待补付 ¥400 ===
    const projReimbCreate = await api("/expense-claims", employeeToken, "POST", {
      claimType: "reimbursement",
      companyEntityId: companyAId,
      projectId: projectAId,
      applicantUserId: employeeId,
      reason: "项目A交通及办公报销",
      requestedAmountCents: "180000",
      lines: [
        {
          expenseCategory: "交通费",
          occurredOn: "2026-12-07",
          purpose: "现场交通",
          receiptCount: 2,
          amountCents: "180000",
          evidenceType: "invoice"
        }
      ]
    });
    expect(projReimbCreate.status).toBe(201);
    const projReimbId = String(projReimbCreate.body.id);
    expect((await api(`/expense-claims/${projReimbId}/submission`, employeeToken, "POST", {})).status).toBe(201);
    const projReimbSubmitted = await api(`/expense-claims/${projReimbId}`, employeeToken);
    expect(projReimbSubmitted.body).toMatchObject({
      loanOffsetAmountCents: "140000",
      companyPayableAmountCents: "40000"
    });

    await approveAllParallel(projReimbId, [compDirectorToken, projectManagerToken, financeDirectorToken, chairmanToken]);
    const projReimbApproved = await api(`/expense-claims/${projReimbId}`, employeeToken);
    expect(projReimbApproved.body).toMatchObject({
      status: "approved_pending_payment",
      loanOffsetAmountCents: "140000",
      companyPayableAmountCents: "40000"
    });
    const projLoanAfterOffset = await api(`/expense-claims/${projLoanId}`, employeeToken);
    expect((projLoanAfterOffset.body.loanAccount as { balanceAmountCents: string }).balanceAmountCents).toBe("0");

    // === E. 无项目报销 ¥500 自动冲销无项目暂支（scopeKey = 'general'，¥1,500 -> ¥1,000）===
    const genReimbCreate = await api("/expense-claims", employeeToken, "POST", {
      claimType: "reimbursement",
      companyEntityId: companyAId,
      applicantUserId: employeeId,
      reason: "公司日常办公报销",
      requestedAmountCents: "50000",
      lines: [
        {
          expenseCategory: "办公费",
          occurredOn: "2026-12-07",
          purpose: "办公用品",
          receiptCount: 1,
          amountCents: "50000",
          evidenceType: "invoice"
        }
      ]
    });
    expect(genReimbCreate.status).toBe(201);
    const genReimbId = String(genReimbCreate.body.id);
    expect((await api(`/expense-claims/${genReimbId}/submission`, employeeToken, "POST", {})).status).toBe(201);
    await approveAllParallel(genReimbId, [compDirectorToken, financeDirectorToken, chairmanToken]);
    const genReimbApproved = await api(`/expense-claims/${genReimbId}`, employeeToken);
    expect(genReimbApproved.body).toMatchObject({
      status: "offset_completed",
      loanOffsetAmountCents: "50000",
      companyPayableAmountCents: "0"
    });
    const nonProjAfterOffset = await api(`/expense-claims/${nonProjId}`, employeeToken);
    expect((nonProjAfterOffset.body.loanAccount as { balanceAmountCents: string }).balanceAmountCents).toBe("100000");

    // === F. 现金退回 ¥400 + 财务主管冲销该笔退回 → 公共现金余额与员工暂支余额双双原子回滚 ===
    const cashRepayVoucher = await uploadVoucher(
      `/expense-claims/${nonProjId}/repayment-voucher-file-uploads?scopeKey=public_cash`,
      compDirectorToken,
      "repay-cash.pdf"
    );
    const cashRepay = await api(`/expense-claims/${nonProjId}/repayments`, compDirectorToken, "POST", {
      amountCents: "40000",
      repaidAt: "2026-12-08",
      paymentMethod: "现金",
      voucherFileId: cashRepayVoucher.id,
      accountScopeKey: "public_cash",
      expectedRegistrationId: cashReg2.id,
      confirmationPassword: password
    });
    expect(cashRepay.status).toBe(201);
    expect(cashRepay.body).toMatchObject({ status: "confirmed", balanceAmountCents: "60000" });
    const repaymentId = String(cashRepay.body.id);
    expect((await latestConfirmedAccount("public_cash")).balanceYuan?.toFixed(2)).toBe("3400.00");

    const reversal = await api(
      `/expense-claims/${nonProjId}/repayments/${repaymentId}/reversal`,
      financeDirectorToken,
      "POST",
      { reason: "收款金额误登冲销", confirmationPassword: password }
    );
    expect(reversal.status).toBe(201);
    expect(reversal.body).toMatchObject({ status: "reversed", balanceAmountCents: "100000" });
    const cashRegFinal = await latestConfirmedAccount("public_cash");
    expect(cashRegFinal.kind).toBe("employee_loan_repayment_reversal");
    expect(cashRegFinal.balanceYuan?.toFixed(2)).toBe("3000.00");

    // 重复冲销必须被拒（仅已生效的余款退回记录可以冲销）
    const duplicateReversal = await api(
      `/expense-claims/${nonProjId}/repayments/${repaymentId}/reversal`,
      financeDirectorToken,
      "POST",
      { reason: "重复冲销", confirmationPassword: password }
    );
    expect(duplicateReversal.status).toBe(400);
    expect(String(duplicateReversal.body.message)).toContain("仅已生效的余款退回记录可以冲销");
  }, 120_000);
});
