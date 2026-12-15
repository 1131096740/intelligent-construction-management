import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { hash } from "bcryptjs";
import { createHash, randomUUID } from "node:crypto";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { PrismaService } from "../database/prisma.service";
import { createApiValidationPipe } from "../validation/api-validation";

const enabled =
  process.env.PETTY_CASH_EXTERNAL_BORROWER_PG16_RUN === "1" ||
  process.env.EMPLOYEE_LOAN_RESTORE_PG16_RUN === "1";

type ExternalBorrowerOption = {
  borrowerKey: string;
  name: string;
  phone: string | null;
  totalBalanceAmountCents: string;
  scopes: Array<{
    scopeKey: string;
    projectId: string | null;
    companyEntityId: string | null;
    balanceAmountCents: string;
    reservedOffsetAmountCents: string;
    availableOffsetAmountCents: string;
  }>;
};

describe("非系统内人员暂支备用金全链路真实 HTTP 与 PostgreSQL 16 T1 验证", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let baseUrl: string;
  let password: string;
  let projectAId: string;
  let projectBId: string;
  let companyAId: string;
  let employeeId: string;
  let employeeToken: string;
  let projBOnlyEmployeeToken: string;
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

    const projectA = await prisma.project.create({
      data: { code: `EXT-LOAN-A-${suffix}`, name: "外部暂支T1项目A" }
    });
    projectAId = projectA.id;

    const projectB = await prisma.project.create({
      data: { code: `EXT-LOAN-B-${suffix}`, name: "外部暂支T1项目B" }
    });
    projectBId = projectB.id;

    const company = await prisma.companyEntity.create({
      data: { name: "外部暂支T1公司A", dataStatus: "complete", isActive: true }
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

    const createActor = async (
      name: string,
      role: string,
      projectIds: string[] = []
    ) => {
      const phone = `138${Math.floor(10000000 + Math.random() * 89999999)}`;
      const user = await prisma.user.create({
        data: { name, phone, passwordHash, mustChangePassword: false, isActive: true }
      });
      const position = await prisma.position.upsert({
        where: { key: role },
        create: { key: role, name: role },
        update: {}
      });
      if (projectIds.length === 0) {
        await prisma.userPosition.create({
          data: { userId: user.id, positionId: position.id, projectId: null }
        });
      } else {
        for (const pid of projectIds) {
          await prisma.userPosition.create({
            data: { userId: user.id, positionId: position.id, projectId: pid }
          });
        }
      }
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

    const emp = await createActor("代办经办人甲", "employee", [projectAId, projectBId]);
    employeeId = emp.userId;
    employeeToken = emp.token;

    const projBOnlyEmp = await createActor("仅项目B员工", "employee", [projectBId]);
    projBOnlyEmployeeToken = projBOnlyEmp.token;

    const comp = await createActor("综合部主管乙", "comprehensive_director");
    compDirectorId = comp.userId;
    compDirectorToken = comp.token;

    const pm = await createActor("项目经理丙", "project_manager", [projectAId, projectBId]);
    projectManagerToken = pm.token;

    const fd = await createActor("财务主管丁", "finance_director");
    financeDirectorToken = fd.token;

    const fs = await createActor("出纳戊", "finance_staff");
    financeStaffToken = fs.token;

    const chair = await createActor("董事长己", "chairman");
    chairmanToken = chair.token;

    for (const pid of [projectAId, projectBId]) {
      await prisma.projectParticipatingCompany.create({
        data: {
          projectId: pid,
          companyEntityId: companyAId,
          companyEntityVersionId: companyVersion.id,
          companyNameSnapshot: company.name,
          effectiveFrom: new Date("2026-01-01"),
          changeReason: "T1验证参与公司初始化",
          addedByUserId: compDirectorId
        }
      });
    }

    const party = await prisma.businessParty.create({
      data: {
        name: "外部暂支T1施工企业",
        normalizedName: `ext-t1-builder-${suffix}`,
        unifiedSocialCreditCode: `91310000EX${suffix.toUpperCase()}`,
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
    for (const pid of [projectAId, projectBId]) {
      await prisma.projectAffiliateAssignment.create({
        data: {
          projectId: pid,
          businessPartyId: party.id,
          businessPartyVersionId: partyVer.id,
          affiliateNameSnapshot: party.name,
          affiliateCreditCodeSnapshot: party.unifiedSocialCreditCode,
          effectiveFrom: new Date("2026-01-01"),
          changeReason: "T1测试初始化",
          assignedByUserId: employeeId
        }
      });
    }

    // Seed RegisteredFundAccount: public_cash (¥10,000, custodian = compDirectorId) & company:companyA (¥20,000)
    const cashAcc = await prisma.registeredFundAccount.create({
      data: { scopeKey: "public_cash", kind: "public_cash", companyEntityId: null, writeRevision: 1 }
    });
    await prisma.publicCashCustody.create({
      data: {
        accountId: cashAcc.id,
        currentCustodianId: compDirectorId,
        initialCustodianId: compDirectorId,
        initialIdempotencyKey: `ext-cash-custody-${suffix}`,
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
          balanceYuan: "10000.0000",
          asOfDate: "2026-12-01",
          evidenceReference: "EXT-CASH-OPEN-1",
          reconciliationNote: "公共现金期初盘点",
          reason: "期初建账",
          idempotencyKey: `ext-cash-open-${suffix}`,
          payloadFingerprint: createHash("sha256").update(`ext-cash-open-${suffix}`).digest("hex"),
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
          amountYuan: "10000.0000"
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
          balanceYuan: "20000.0000",
          asOfDate: "2026-12-01",
          evidenceReference: "EXT-COMP-OPEN-1",
          reconciliationNote: "公司银行对账单期初",
          reason: "期初建账",
          idempotencyKey: `ext-comp-open-${suffix}`,
          payloadFingerprint: createHash("sha256").update(`ext-comp-open-${suffix}`).digest("hex"),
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
            amountYuan: "12000.0000"
          },
          {
            registrationId: compReg.id,
            lineNo: 2,
            sourceStatus: "known",
            sourceName: "公司日常池",
            projectStatus: "company_daily",
            projectId: null,
            amountYuan: "8000.0000"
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

  async function uploadPdf(path: string, token: string, filename: string) {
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

  (enabled ? it : it.skip)(
    "1. PostgreSQL 16 DB CHECK 约束直接拒绝非法 EmployeeProjectLoanAccount 与 OfflinePaidBackfillRecord 借款人元组",
    async () => {
      // EmployeeProjectLoanAccount_borrower_identity_check:
      // (a) system_user with NULL userId
      await expect(
        prisma.employeeProjectLoanAccount.create({
          data: {
            borrowerKind: "system_user",
            borrowerKey: `user:${employeeId}`,
            userId: null,
            scopeKey: `project:${projectAId}`,
            projectId: projectAId
          }
        })
      ).rejects.toThrow(/EmployeeProjectLoanAccount_borrower_identity_check/u);

      // (b) external_person with non-NULL userId
      await expect(
        prisma.employeeProjectLoanAccount.create({
          data: {
            borrowerKind: "external_person",
            borrowerKey: "external:非法混用",
            userId: employeeId,
            borrowerNameSnapshot: "非法混用",
            scopeKey: `project:${projectAId}`,
            projectId: projectAId
          }
        })
      ).rejects.toThrow(/EmployeeProjectLoanAccount_borrower_identity_check/u);

      // (c) external_person with blank borrowerNameSnapshot
      await expect(
        prisma.employeeProjectLoanAccount.create({
          data: {
            borrowerKind: "external_person",
            borrowerKey: "external:空白姓名",
            userId: null,
            borrowerNameSnapshot: "   ",
            scopeKey: `project:${projectAId}`,
            projectId: projectAId
          }
        })
      ).rejects.toThrow(/EmployeeProjectLoanAccount_borrower_identity_check/u);

      // (d) external_person with blank borrowerPhoneSnapshot
      await expect(
        prisma.employeeProjectLoanAccount.create({
          data: {
            borrowerKind: "external_person",
            borrowerKey: "external:空白电话",
            userId: null,
            borrowerNameSnapshot: "空白电话",
            borrowerPhoneSnapshot: "   ",
            scopeKey: `project:${projectAId}`,
            projectId: projectAId
          }
        })
      ).rejects.toThrow(/EmployeeProjectLoanAccount_borrower_identity_check/u);

      // OfflinePaidBackfillRecord_loan_tuple_check:
      const cashAcc = await prisma.registeredFundAccount.findUniqueOrThrow({ where: { scopeKey: "public_cash" } });
      const proof = await uploadPdf("/offline-paid-backfills/proof-file-uploads", compDirectorToken, "check-proof.pdf");
      const baseBackfill = {
        accountId: cashAcc.id,
        scopeKey: "public_cash",
        accountKind: "public_cash",
        accountNameSnapshot: "公共现金",
        openingTreatment: "post_opening_deduct",
        status: "confirmed",
        paidOn: "2026-12-08",
        paidAmountCents: 10000n,
        payeeName: "DB CHECK 测试对象",
        summary: "DB CHECK 约束测试",
        reason: "DB CHECK 约束测试",
        combinedApprovalAndPaymentProof: true,
        approvalProofFileId: proof.id,
        idempotencyKey: `check-bf-${randomUUID()}`,
        payloadFingerprint: createHash("sha256").update(randomUUID()).digest("hex"),
        createdByUserId: compDirectorId,
        createdByNameSnapshot: "综合部主管乙",
        createdByRoleKey: "comprehensive_director"
      };

      // (e) employee_loan with neither loanBorrowerUserId nor loanBorrowerNameSnapshot
      await expect(
        prisma.offlinePaidBackfillRecord.create({
          data: {
            ...baseBackfill,
            code: `BL-CHK-1-${randomUUID().slice(0, 6)}`,
            idempotencyKey: `check-bf-1-${randomUUID()}`,
            businessType: "employee_loan",
            loanBorrowerUserId: null,
            loanBorrowerNameSnapshot: null,
            loanOffsetStatus: "none",
            loanOffsetAmountCents: 0n,
            loanRepaidAmountCents: 0n,
            remainingLoanAmountCents: 10000n
          }
        })
      ).rejects.toThrow(/OfflinePaidBackfillRecord_loan_tuple_check/u);

      // (f) employee_loan with blank loanBorrowerNameSnapshot
      await expect(
        prisma.offlinePaidBackfillRecord.create({
          data: {
            ...baseBackfill,
            code: `BL-CHK-2-${randomUUID().slice(0, 6)}`,
            idempotencyKey: `check-bf-2-${randomUUID()}`,
            businessType: "employee_loan",
            loanBorrowerUserId: null,
            loanBorrowerNameSnapshot: "   ",
            loanOffsetStatus: "none",
            loanOffsetAmountCents: 0n,
            loanRepaidAmountCents: 0n,
            remainingLoanAmountCents: 10000n
          }
        })
      ).rejects.toThrow(/OfflinePaidBackfillRecord_loan_tuple_check/u);

      // (g) non-employee_loan with loanBorrowerNameSnapshot set
      await expect(
        prisma.offlinePaidBackfillRecord.create({
          data: {
            ...baseBackfill,
            code: `BL-CHK-3-${randomUUID().slice(0, 6)}`,
            idempotencyKey: `check-bf-3-${randomUUID()}`,
            businessType: "expense_reimbursement",
            loanBorrowerUserId: null,
            loanBorrowerNameSnapshot: "不应存在的借款人",
            loanOffsetStatus: null,
            loanOffsetAmountCents: 0n,
            loanRepaidAmountCents: 0n,
            remainingLoanAmountCents: 0n
          }
        })
      ).rejects.toThrow(/OfflinePaidBackfillRecord_loan_tuple_check/u);

      // (h) employee_loan XOR: system loanBorrowerUserId combined with loanBorrowerNameSnapshot or phone
      await expect(
        prisma.offlinePaidBackfillRecord.create({
          data: {
            ...baseBackfill,
            code: `BL-CHK-4-${randomUUID().slice(0, 6)}`,
            idempotencyKey: `check-bf-4-${randomUUID()}`,
            businessType: "employee_loan",
            loanBorrowerUserId: employeeId,
            loanBorrowerNameSnapshot: "非法并存姓名",
            loanOffsetStatus: "none",
            loanOffsetAmountCents: 0n,
            loanRepaidAmountCents: 0n,
            remainingLoanAmountCents: 10000n
          }
        })
      ).rejects.toThrow(/OfflinePaidBackfillRecord_loan_tuple_check/u);

      await expect(
        prisma.offlinePaidBackfillRecord.create({
          data: {
            ...baseBackfill,
            code: `BL-CHK-5-${randomUUID().slice(0, 6)}`,
            idempotencyKey: `check-bf-5-${randomUUID()}`,
            businessType: "employee_loan",
            loanBorrowerUserId: employeeId,
            loanBorrowerPhoneSnapshot: "13800138000",
            loanOffsetStatus: "none",
            loanOffsetAmountCents: 0n,
            loanRepaidAmountCents: 0n,
            remainingLoanAmountCents: 10000n
          }
        })
      ).rejects.toThrow(/OfflinePaidBackfillRecord_loan_tuple_check/u);
    }
  );

  (enabled ? it : it.skip)(
    "2. 非系统内人员暂支全链路：发起/审批/放款 -> 报销自动冲账(预留/撤回释放/驳回释放/审批过账) -> 跨项目隔离 -> 退还与冲销 -> 线下补录同账户合并与options聚合",
    async () => {
      // === A. 校验非系统内人员暂支：姓名必填，电话选填 ===
      const missingNameRes = await api("/expense-claims", employeeToken, "POST", {
        claimType: "loan",
        loanFundingChannel: "public_cash",
        projectId: projectAId,
        applicantName: "   ",
        reason: "缺少借款人姓名",
        requestedAmountCents: "50000",
        loanExpectedClearanceOn: "2026-12-31"
      });
      expect(missingNameRes.status).toBe(400);

      // 无电话发起项目A外部暂支 ¥2,000（含前后空格测试规范化）
      const extLoanCreate = await api("/expense-claims", employeeToken, "POST", {
        claimType: "loan",
        loanFundingChannel: "public_cash",
        projectId: projectAId,
        applicantName: "  张师傅  ",
        reason: "项目A现场班组备用金",
        requestedAmountCents: "200000",
        loanExpectedClearanceOn: "2026-12-31"
      });
      expect(extLoanCreate.status).toBe(201);
      const extLoanId = String(extLoanCreate.body.id);

      const extLoanDraft = await api(`/expense-claims/${extLoanId}`, employeeToken);
      expect(extLoanDraft.status).toBe(200);
      expect(extLoanDraft.body).toMatchObject({
        applicantUserId: null,
        applicantNameSnapshot: "张师傅",
        applicantPhoneSnapshot: null
      });

      // 提交 -> 4 节点并联审批 -> 公共现金放款 ¥2,000
      expect((await api(`/expense-claims/${extLoanId}/submission`, employeeToken, "POST", {})).status).toBe(201);
      await approveAllParallel(extLoanId, [compDirectorToken, projectManagerToken, financeDirectorToken, chairmanToken]);

      const cashReg1 = await latestConfirmedAccount("public_cash");
      const cashVoucher = await uploadPdf(
        `/expense-claims/${extLoanId}/disbursement-voucher-file-uploads?scopeKey=public_cash`,
        compDirectorToken,
        "ext-loan-disburse.pdf"
      );
      const disburseRes = await api(`/expense-claims/${extLoanId}/disbursements`, compDirectorToken, "POST", {
        amountCents: "200000",
        paidAt: "2026-12-08",
        paymentMethod: "现金",
        voucherFileId: cashVoucher.id,
        confirmationPassword: password,
        registeredFunding: {
          scopeKey: "public_cash",
          expectedRegistrationId: cashReg1.id,
          sourceAllocations: [{ sourceBatchId: cashReg1.sources[0]!.id, amountCents: "200000" }]
        }
      });
      expect(disburseRes.status).toBe(201);
      expect(disburseRes.body).toMatchObject({ status: "disbursed", fundingChannel: "public_cash" });

      // 核验 EmployeeProjectLoanAccount 真实落库字段
      const loanAccount = await prisma.employeeProjectLoanAccount.findUniqueOrThrow({
        where: {
          borrowerKey_scopeKey: {
            borrowerKey: "external:张师傅",
            scopeKey: `project:${projectAId}`
          }
        }
      });
      expect(loanAccount.borrowerKind).toBe("external_person");
      expect(loanAccount.userId).toBeNull();
      expect(loanAccount.borrowerKey).toBe("external:张师傅");
      expect(loanAccount.borrowerNameSnapshot).toBe("张师傅");
      expect(loanAccount.borrowerPhoneSnapshot).toBeNull();
      expect(loanAccount.balanceAmountCents).toBe(200000n);
      expect(loanAccount.reservedOffsetAmountCents).toBe(0n);

      // === B. 同项目同规范化姓名外部报销：提交预留 -> 撤回释放 -> 再提预留 -> 驳回释放 -> 再提审批过账 ===
      const extReimb1Create = await api("/expense-claims", employeeToken, "POST", {
        claimType: "reimbursement",
        companyEntityId: companyAId,
        projectId: projectAId,
        applicantName: "　张师傅 ",
        reason: "项目A现场零星辅材报销",
        requestedAmountCents: "80000",
        lines: [
          {
            expenseCategory: "辅材费",
            occurredOn: "2026-12-08",
            purpose: "现场采购辅材",
            receiptCount: 2,
            amountCents: "80000",
            evidenceType: "invoice"
          }
        ]
      });
      expect(extReimb1Create.status).toBe(201);
      const extReimb1Id = String(extReimb1Create.body.id);

      // 1) 提交 -> 预留 ¥800
      expect((await api(`/expense-claims/${extReimb1Id}/submission`, employeeToken, "POST", {})).status).toBe(201);
      const afterSubmit1 = await api(`/expense-claims/${extReimb1Id}`, employeeToken);
      expect(afterSubmit1.body).toMatchObject({
        loanOffsetAmountCents: "80000",
        companyPayableAmountCents: "0"
      });
      const accAfterReserve1 = await prisma.employeeProjectLoanAccount.findUniqueOrThrow({
        where: { id: loanAccount.id }
      });
      expect(accAfterReserve1.balanceAmountCents).toBe(200000n);
      expect(accAfterReserve1.reservedOffsetAmountCents).toBe(80000n);

      // 2) 撤回 -> 释放预留
      const approvalInstance1 = String(afterSubmit1.body.approvalInstanceId);
      const withdrawRes = await api(`/expense-claims/${extReimb1Id}/withdrawal`, employeeToken, "POST", {
        approvalInstanceId: approvalInstance1
      });
      expect(withdrawRes.status).toBe(201);
      const accAfterWithdraw = await prisma.employeeProjectLoanAccount.findUniqueOrThrow({
        where: { id: loanAccount.id }
      });
      expect(accAfterWithdraw.reservedOffsetAmountCents).toBe(0n);
      expect(accAfterWithdraw.balanceAmountCents).toBe(200000n);

      // 3) 重提 -> 再次预留 ¥800 -> 综合部主管驳回 -> 再次释放预留
      expect((await api(`/expense-claims/${extReimb1Id}/submission`, employeeToken, "POST", {})).status).toBe(201);
      expect(
        (await prisma.employeeProjectLoanAccount.findUniqueOrThrow({ where: { id: loanAccount.id } }))
          .reservedOffsetAmountCents
      ).toBe(80000n);

      const compReviewDetail = await api(`/expense-claims/${extReimb1Id}`, compDirectorToken);
      const rejectApproval = compReviewDetail.body.approval as {
        approvalInstanceId: string;
        actionableDuties: Array<{ index: number }>;
      };
      expect(
        (
          await api(`/expense-claims/${extReimb1Id}/approval`, compDirectorToken, "POST", {
            decision: "reject",
            comment: "请补充明细说明",
            approvalInstanceId: rejectApproval.approvalInstanceId,
            approvalDutyIndex: rejectApproval.actionableDuties[0]!.index
          })
        ).status
      ).toBe(201);
      const accAfterReject = await prisma.employeeProjectLoanAccount.findUniqueOrThrow({
        where: { id: loanAccount.id }
      });
      expect(accAfterReject.reservedOffsetAmountCents).toBe(0n);
      expect(accAfterReject.balanceAmountCents).toBe(200000n);

      // 4) 再次提交 -> 4 节点审批通过 -> 正式过账冲账 ¥800，余额 ¥2,000 -> ¥1,200
      expect((await api(`/expense-claims/${extReimb1Id}/submission`, employeeToken, "POST", {})).status).toBe(201);
      await approveAllParallel(extReimb1Id, [
        compDirectorToken,
        projectManagerToken,
        financeDirectorToken,
        chairmanToken
      ]);
      const extReimb1Approved = await api(`/expense-claims/${extReimb1Id}`, employeeToken);
      expect(extReimb1Approved.body).toMatchObject({
        status: "offset_completed",
        loanOffsetAmountCents: "80000",
        companyPayableAmountCents: "0"
      });
      const accAfterPost1 = await prisma.employeeProjectLoanAccount.findUniqueOrThrow({
        where: { id: loanAccount.id }
      });
      expect(accAfterPost1.balanceAmountCents).toBe(120000n);
      expect(accAfterPost1.reservedOffsetAmountCents).toBe(0n);

      // === C. 跨项目 / 无项目隔离验证：项目B及公司日常同名外部报销绝不冲抵项目A余额 ===
      const projBReimbCreate = await api("/expense-claims", employeeToken, "POST", {
        claimType: "reimbursement",
        companyEntityId: companyAId,
        projectId: projectBId,
        applicantName: "张师傅",
        reason: "项目B外部人员交通报销",
        requestedAmountCents: "50000",
        lines: [
          {
            expenseCategory: "交通费",
            occurredOn: "2026-12-08",
            purpose: "项目B差旅",
            receiptCount: 1,
            amountCents: "50000",
            evidenceType: "invoice"
          }
        ]
      });
      expect(projBReimbCreate.status).toBe(201);
      const projBReimbId = String(projBReimbCreate.body.id);
      expect((await api(`/expense-claims/${projBReimbId}/submission`, employeeToken, "POST", {})).status).toBe(201);
      const projBReimbDetail = await api(`/expense-claims/${projBReimbId}`, employeeToken);
      expect(projBReimbDetail.body).toMatchObject({
        loanOffsetAmountCents: "0",
        companyPayableAmountCents: "50000"
      });

      const generalReimbCreate = await api("/expense-claims", employeeToken, "POST", {
        claimType: "reimbursement",
        companyEntityId: companyAId,
        applicantName: "张师傅",
        reason: "公司日常外部人员报销",
        requestedAmountCents: "30000",
        lines: [
          {
            expenseCategory: "办公费",
            occurredOn: "2026-12-08",
            purpose: "公司日常",
            receiptCount: 1,
            amountCents: "30000",
            evidenceType: "invoice"
          }
        ]
      });
      expect(generalReimbCreate.status).toBe(201);
      const generalReimbId = String(generalReimbCreate.body.id);
      expect((await api(`/expense-claims/${generalReimbId}/submission`, employeeToken, "POST", {})).status).toBe(201);
      const generalReimbDetail = await api(`/expense-claims/${generalReimbId}`, employeeToken);
      expect(generalReimbDetail.body).toMatchObject({
        loanOffsetAmountCents: "0",
        companyPayableAmountCents: "30000"
      });
      expect(
        (await prisma.employeeProjectLoanAccount.findUniqueOrThrow({ where: { id: loanAccount.id } }))
          .balanceAmountCents
      ).toBe(120000n);

      // === D. 外部暂支退还 ¥400 到公司账户 + 财务主管冲销退还 ===
      const compReg1 = await latestConfirmedAccount(`company:${companyAId}`);
      const repayVoucher = await uploadPdf(
        `/expense-claims/${extLoanId}/repayment-voucher-file-uploads`,
        financeStaffToken,
        "ext-repay.pdf"
      );
      const repayRes = await api(`/expense-claims/${extLoanId}/repayments`, financeStaffToken, "POST", {
        amountCents: "40000",
        repaidAt: "2026-12-09",
        paymentMethod: "银行转账",
        voucherFileId: repayVoucher.id,
        accountScopeKey: `company:${companyAId}`,
        expectedRegistrationId: compReg1.id,
        confirmationPassword: password,
        note: "张师傅退回部分备用金"
      });
      expect(repayRes.status).toBe(201);
      expect(repayRes.body).toMatchObject({ status: "confirmed", balanceAmountCents: "80000" });
      const repaymentId = String(repayRes.body.id);

      const compRegAfterRepay = await latestConfirmedAccount(`company:${companyAId}`);
      expect(compRegAfterRepay.kind).toBe("employee_loan_repayment");
      expect(compRegAfterRepay.balanceYuan?.toFixed(2)).toBe("20400.00");
      expect(
        (await prisma.employeeProjectLoanAccount.findUniqueOrThrow({ where: { id: loanAccount.id } }))
          .balanceAmountCents
      ).toBe(80000n);

      const reverseRepayRes = await api(
        `/expense-claims/${extLoanId}/repayments/${repaymentId}/reversal`,
        financeDirectorToken,
        "POST",
        { reason: "收款金额误登冲销", confirmationPassword: password }
      );
      expect(reverseRepayRes.status).toBe(201);
      expect(reverseRepayRes.body).toMatchObject({ status: "reversed", balanceAmountCents: "120000" });

      const compRegAfterReversal = await latestConfirmedAccount(`company:${companyAId}`);
      expect(compRegAfterReversal.kind).toBe("employee_loan_repayment_reversal");
      expect(compRegAfterReversal.balanceYuan?.toFixed(2)).toBe("20000.00");
      expect(
        (await prisma.employeeProjectLoanAccount.findUniqueOrThrow({ where: { id: loanAccount.id } }))
          .balanceAmountCents
      ).toBe(120000n);

      // === E. 线下已付补录（employee_loan）同名带多余空格 + 补充手机号 -> 复用同一 EmployeeProjectLoanAccount 行 ===
      const cashReg2 = await latestConfirmedAccount("public_cash");
      const bfProof = await uploadPdf(
        "/offline-paid-backfills/proof-file-uploads",
        compDirectorToken,
        "ext-backfill-proof.pdf"
      );
      const backfillRes = await api("/offline-paid-backfills", compDirectorToken, "POST", {
        businessType: "employee_loan",
        scopeKey: "public_cash",
        openingTreatment: "post_opening_deduct",
        paidOn: "2026-12-09",
        paidAmountCents: "50000",
        projectId: projectAId,
        loanBorrowerUserId: null,
        loanBorrowerName: "  张师傅　 ",
        loanBorrowerPhone: "13800138999",
        loanOffsetStatus: "none",
        summary: "线下已付外部人员补充备用金",
        combinedApprovalAndPaymentProof: true,
        approvalProofFileId: bfProof.id,
        expectedRegistrationId: cashReg2.id,
        sourceAllocations: [{ sourceBatchId: cashReg2.sources[0]!.id, amountCents: "50000" }],
        confirmationPassword: password,
        idempotencyKey: `ext-bf-${randomUUID()}`
      });
      expect(backfillRes.status).toBe(201);
      expect(backfillRes.body).toMatchObject({
        status: "confirmed",
        loanBorrowerUserId: null,
        loanBorrowerName: "张师傅",
        loanBorrowerPhone: "13800138999"
      });

      // 核验严格共享同一 EmployeeProjectLoanAccount 行，余额 120,000 + 50,000 = 170,000，且电话已补齐
      const allZhangAccounts = await prisma.employeeProjectLoanAccount.findMany({
        where: { borrowerKey: "external:张师傅", scopeKey: `project:${projectAId}` }
      });
      expect(allZhangAccounts).toHaveLength(1);
      expect(allZhangAccounts[0]!.id).toBe(loanAccount.id);
      expect(allZhangAccounts[0]!.balanceAmountCents).toBe(170000n);
      expect(allZhangAccounts[0]!.borrowerPhoneSnapshot).toBe("13800138999");

      // === F. 校验 GET /expense-claims/create-options 与 GET /offline-paid-backfills/options 返回准确的 externalLoanBorrowers ===
      const claimOptionsRes = await api("/expense-claims/create-options", employeeToken);
      expect(claimOptionsRes.status).toBe(200);
      const claimBorrowers = claimOptionsRes.body.externalLoanBorrowers as ExternalBorrowerOption[];
      const claimZhang = claimBorrowers.find((b) => b.borrowerKey === "external:张师傅");
      expect(claimZhang).toEqual({
        borrowerKey: "external:张师傅",
        name: "张师傅",
        phone: "13800138999",
        totalBalanceAmountCents: "170000",
        scopes: [
          {
            scopeKey: `project:${projectAId}`,
            projectId: projectAId,
            companyEntityId: null,
            balanceAmountCents: "170000",
            reservedOffsetAmountCents: "0",
            availableOffsetAmountCents: "170000"
          }
        ]
      });

      // 仅项目B可见的员工调用 create-options 绝对不能泄漏项目A外部借款人（防跨项目 PII 泄漏）
      const projBOnlyOptionsRes = await api("/expense-claims/create-options", projBOnlyEmployeeToken);
      expect(projBOnlyOptionsRes.status).toBe(200);
      const projBOnlyBorrowers = projBOnlyOptionsRes.body.externalLoanBorrowers as ExternalBorrowerOption[];
      expect(projBOnlyBorrowers.find((b) => b.borrowerKey === "external:张师傅")).toBeUndefined();

      const backfillOptionsRes = await api("/offline-paid-backfills/options", compDirectorToken);
      expect(backfillOptionsRes.status).toBe(200);
      const backfillBorrowers = backfillOptionsRes.body.externalLoanBorrowers as ExternalBorrowerOption[];
      const backfillZhang = backfillBorrowers.find((b) => b.borrowerKey === "external:张师傅");
      expect(backfillZhang).toEqual({
        borrowerKey: "external:张师傅",
        name: "张师傅",
        phone: "13800138999",
        totalBalanceAmountCents: "170000",
        scopes: [
          {
            scopeKey: `project:${projectAId}`,
            projectId: projectAId,
            companyEntityId: null,
            balanceAmountCents: "170000",
            reservedOffsetAmountCents: "0",
            availableOffsetAmountCents: "170000"
          }
        ]
      });

      // === G. 后续外部报销 ¥2,000 自动冲抵合并余额（含补录部分）¥1,700，公司待补付 ¥300 ===
      const extReimb2Create = await api("/expense-claims", employeeToken, "POST", {
        claimType: "reimbursement",
        companyEntityId: companyAId,
        projectId: projectAId,
        applicantName: "张师傅",
        applicantPhone: "13800138999",
        reason: "项目A合并清账报销",
        requestedAmountCents: "200000",
        lines: [
          {
            expenseCategory: "材料费",
            occurredOn: "2026-12-09",
            purpose: "项目A完工清账",
            receiptCount: 3,
            amountCents: "200000",
            evidenceType: "invoice"
          }
        ]
      });
      expect(extReimb2Create.status).toBe(201);
      const extReimb2Id = String(extReimb2Create.body.id);
      expect((await api(`/expense-claims/${extReimb2Id}/submission`, employeeToken, "POST", {})).status).toBe(201);
      await approveAllParallel(extReimb2Id, [
        compDirectorToken,
        projectManagerToken,
        financeDirectorToken,
        chairmanToken
      ]);

      const extReimb2Approved = await api(`/expense-claims/${extReimb2Id}`, employeeToken);
      expect(extReimb2Approved.body).toMatchObject({
        status: "approved_pending_payment",
        loanOffsetAmountCents: "170000",
        companyPayableAmountCents: "30000"
      });
      const accFinal = await prisma.employeeProjectLoanAccount.findUniqueOrThrow({
        where: { id: loanAccount.id }
      });
      expect(accFinal.balanceAmountCents).toBe(0n);
      expect(accFinal.reservedOffsetAmountCents).toBe(0n);
    },
    120_000
  );

  (enabled ? it : it.skip)(
    "3. 并发首次建账验证：同一全新非系统内借款人经公共现金与公司账户同时放款/补录，无 P2002 唯一键冲突且汇总余额精确",
    async () => {
      // Create & approve two loans for the same brand-new external borrower in projectA:
      // one via public_cash (¥300), one via company (¥700)
      const createAndApprove = async (channel: "public_cash" | "company", amountCents: string, reason: string) => {
        const created = await api("/expense-claims", employeeToken, "POST", {
          claimType: "loan",
          loanFundingChannel: channel,
          projectId: projectAId,
          applicantName: "并发测试员",
          applicantPhone: channel === "company" ? "13700137000" : undefined,
          reason,
          requestedAmountCents: amountCents,
          loanExpectedClearanceOn: "2026-12-31"
        });
        expect(created.status).toBe(201);
        const claimId = String(created.body.id);
        expect((await api(`/expense-claims/${claimId}/submission`, employeeToken, "POST", {})).status).toBe(201);
        await approveAllParallel(claimId, [
          compDirectorToken,
          projectManagerToken,
          financeDirectorToken,
          chairmanToken
        ]);
        return claimId;
      };

      const [cashLoanId, compLoanId] = await Promise.all([
        createAndApprove("public_cash", "30000", "并发测试现金暂支"),
        createAndApprove("company", "70000", "并发测试公司暂支")
      ]);

      const [cashReg, compReg, cashVoucher, compVoucher] = await Promise.all([
        latestConfirmedAccount("public_cash"),
        latestConfirmedAccount(`company:${companyAId}`),
        uploadPdf(
          `/expense-claims/${cashLoanId}/disbursement-voucher-file-uploads?scopeKey=public_cash`,
          compDirectorToken,
          "race-cash.pdf"
        ),
        uploadPdf(
          `/expense-claims/${compLoanId}/disbursement-voucher-file-uploads`,
          financeStaffToken,
          "race-comp.pdf"
        )
      ]);
      const projABatch = compReg.sources.find((s) => s.projectStatus === "project")!;

      // Fire both disbursements concurrently against distinct RegisteredFundAccounts for the SAME new (borrowerKey, scopeKey)
      const [cashDisburseRes, compDisburseRes] = await Promise.all([
        api(`/expense-claims/${cashLoanId}/disbursements`, compDirectorToken, "POST", {
          amountCents: "30000",
          paidAt: "2026-12-10",
          paymentMethod: "现金",
          voucherFileId: cashVoucher.id,
          confirmationPassword: password,
          registeredFunding: {
            scopeKey: "public_cash",
            expectedRegistrationId: cashReg.id,
            sourceAllocations: [{ sourceBatchId: cashReg.sources[0]!.id, amountCents: "30000" }]
          }
        }),
        api(`/expense-claims/${compLoanId}/disbursements`, financeStaffToken, "POST", {
          amountCents: "70000",
          paidAt: "2026-12-10",
          paymentMethod: "银行转账",
          voucherFileId: compVoucher.id,
          confirmationPassword: password,
          registeredFunding: {
            scopeKey: `company:${companyAId}`,
            expectedRegistrationId: compReg.id,
            sourceAllocations: [{ sourceBatchId: projABatch.id, amountCents: "70000" }]
          }
        })
      ]);

      expect(cashDisburseRes.status).toBe(201);
      expect(compDisburseRes.status).toBe(201);

      const raceAccounts = await prisma.employeeProjectLoanAccount.findMany({
        where: { borrowerKey: "external:并发测试员", scopeKey: `project:${projectAId}` }
      });
      expect(raceAccounts).toHaveLength(1);
      expect(raceAccounts[0]!.borrowerKind).toBe("external_person");
      expect(raceAccounts[0]!.userId).toBeNull();
      expect(raceAccounts[0]!.balanceAmountCents).toBe(100000n);
      expect(raceAccounts[0]!.borrowerPhoneSnapshot).toBe("13700137000");
    },
    120_000
  );
});
