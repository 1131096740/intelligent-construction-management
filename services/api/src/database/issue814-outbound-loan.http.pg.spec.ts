import "reflect-metadata";

import { NestFactory } from "@nestjs/core";
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { JwtTokenService } from "../auth/jwt-token.service";
import { createApiValidationPipe } from "../validation/api-validation";
import { PrismaService } from "./prisma.service";

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8k8AAAAASUVORK5CYII=",
  "base64"
);

const shouldRun = process.env.ISSUE814_PG16_RUN === "1";
const testFn = shouldRun ? it : it.skip;

function shiftChinaDate(yyyyMmDd: string, deltaDays: number): string {
  const [y, m, d] = yyyyMmDd.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + deltaDays));
  const yr = dt.getUTCFullYear();
  const mo = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dy = String(dt.getUTCDate()).padStart(2, "0");
  return `${yr}-${mo}-${dy}`;
}

testFn(
  "Issue #814 real PG16 (non-superuser jiangkong_runtime) T1 acceptance: approval 3/4-node parallel flow, payment execution authority, concurrent cap guard, attached bank fees, 5-state backfill & repayment, 3-state date guard, cross-table file reuse guard, cross-correction reversal block & rolling FIFO overdue ledger",
  async () => {
    const ownerUrl = process.env.ISSUE814_OWNER_URL;
    if (!ownerUrl) throw new Error("Missing ISSUE814_OWNER_URL");

    const ownerDb = new PrismaClient({ datasources: { db: { url: ownerUrl } } });
    await ownerDb.$connect();

    const app = await NestFactory.create(AppModule, { logger: ["error"] });
    app.useGlobalPipes(createApiValidationPipe());
    app.getHttpAdapter().getInstance().set("json replacer", apiJsonReplacer);
    await app.listen(0, "127.0.0.1");
    const address = app.getHttpServer().address();
    const base = `http://127.0.0.1:${address.port}`;

    const requestJson = async (
      token: string,
      method: string,
      path: string,
      body?: unknown
    ): Promise<{ status: number; body: Record<string, unknown> }> => {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body !== undefined ? { "content-type": "application/json" } : {})
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      });
      const text = await res.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        parsed = { raw: text };
      }
      return { status: res.status, body: parsed };
    };

    const uploadPng = async (
      token: string,
      path: string,
      filename = "voucher.png",
      salt = randomUUID()
    ): Promise<{ status: number; body: Record<string, unknown> }> => {
      const form = new FormData();
      const bytes = Buffer.concat([ONE_PIXEL_PNG, Buffer.from(salt)]);
      form.append("file", new Blob([bytes], { type: "image/png" }), filename);
      const res = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: form
      });
      const text = await res.text();
      return {
        status: res.status,
        body: text ? (JSON.parse(text) as Record<string, unknown>) : {}
      };
    };

    try {
      const runtimePrisma = app.get(PrismaService);
      const jwtTokens = app.get(JwtTokenService);

      const suffix = randomBytes(3).toString("hex");
      const password = `Issue814Pass!${suffix}`;
      const passwordHash = await hash(password, 10);
      const todayChina = chinaDateOnly(new Date());
      const anchorDate = shiftChinaDate(todayChina, -5);
      const beforeAnchorDate = shiftChinaDate(todayChina, -10);
      const afterAnchorDate = shiftChinaDate(todayChina, -2);
      const overdueDate = shiftChinaDate(todayChina, -3);

      // -----------------------------------------------------------------------
      // 1. Verify restricted non-superuser jiangkong_runtime identity
      // -----------------------------------------------------------------------
      const [identity] = await runtimePrisma.$queryRaw<
        Array<{ actor: string; superuser: boolean }>
      >`
        SELECT current_user::text AS actor, rolsuper AS superuser
        FROM pg_roles WHERE rolname = current_user
      `;
      expect(identity).toEqual({ actor: "jiangkong_runtime", superuser: false });

      // -----------------------------------------------------------------------
      // 2. Seed positions, actors, signatures, companies, projects & fund accounts
      // -----------------------------------------------------------------------
      const ensurePosition = (key: string, name: string) =>
        ownerDb.position.upsert({ where: { key }, update: {}, create: { key, name } });
      const posMap = {
        comprehensive_director: await ensurePosition("comprehensive_director", "综合部主管"),
        comprehensive_staff: await ensurePosition("comprehensive_staff", "综合部人员"),
        finance_director: await ensurePosition("finance_director", "财务主管"),
        finance_staff: await ensurePosition("finance_staff", "出纳"),
        finance_accountant: await ensurePosition("finance_accountant", "会计"),
        chairman: await ensurePosition("chairman", "董事长"),
        general_manager: await ensurePosition("general_manager", "总经理"),
        project_manager: await ensurePosition("project_manager", "项目经理"),
        employee: await ensurePosition("employee", "员工")
      };

      let phoneSeq = 8140001;
      const makeActor = async (
        name: string,
        globalRoles: Array<keyof typeof posMap>,
        options?: { uploadSignature?: boolean }
      ) => {
        phoneSeq += 1;
        const user = await ownerDb.user.create({
          data: {
            name,
            phone: `1814${String(phoneSeq).slice(0, 7)}`,
            passwordHash,
            mustChangePassword: false,
            isActive: true
          }
        });
        for (const key of globalRoles) {
          await ownerDb.userPosition.create({
            data: { userId: user.id, positionId: posMap[key].id, projectId: null }
          });
        }
        const token = jwtTokens.signAccessToken({
          id: user.id,
          phone: user.phone,
          name: user.name
        });
        if (options?.uploadSignature) {
          const sigRes = await uploadPng(token, "/me/signature/canvas", "sig.png");
          expect(sigRes.status).toBe(201);
        }
        return { user, token };
      };

      const compDirector = await makeActor("综合主管", ["comprehensive_director"], {
        uploadSignature: true
      });
      const compStaff = await makeActor("综合专员", ["comprehensive_staff"]);
      const finDirector = await makeActor("财务主管", ["finance_director"], {
        uploadSignature: true
      });
      const cashier = await makeActor("出纳员", ["finance_staff"]);
      const accountant = await makeActor("会计只读", ["finance_accountant"]);
      const chairman = await makeActor("董事长", ["chairman"], { uploadSignature: true });
      const pmA = await makeActor("项目A经理", ["employee"], { uploadSignature: true });
      const ordinaryEmployee = await makeActor("普通员工", ["employee"]);

      const projectA = await ownerDb.project.create({
        data: { code: `PRJ-A-${suffix}`, name: `对外出借项目A-${suffix}`, isActive: true }
      });
      const projectB = await ownerDb.project.create({
        data: { code: `PRJ-B-${suffix}`, name: `对外出借项目B-${suffix}`, isActive: true }
      });
      await ownerDb.userPosition.create({
        data: {
          userId: pmA.user.id,
          positionId: posMap.project_manager.id,
          projectId: projectA.id
        }
      });

      const companyA = await ownerDb.companyEntity.create({
        data: {
          name: `建工测试甲公司-${suffix}`,
          unifiedSocialCreditCode: `91310000${suffix.toUpperCase()}8141`,
          isActive: true
        }
      });

      const seedRegisteredAccount = async (params: {
        kind: "company" | "public_cash";
        scopeKey: string;
        companyEntityId: string | null;
        balanceYuan: string;
        sourceName: string;
        custodianUserId?: string;
      }) => {
        const account = await ownerDb.registeredFundAccount.create({
          data: {
            kind: params.kind,
            scopeKey: params.scopeKey,
            companyEntityId: params.companyEntityId,
            writeRevision: 1
          }
        });
        if (params.kind === "public_cash" && params.custodianUserId) {
          await ownerDb.publicCashCustody.create({
            data: {
              accountId: account.id,
              currentCustodianId: params.custodianUserId,
              initialCustodianId: params.custodianUserId,
              initialIdempotencyKey: randomUUID(),
              initialRevision: 1
            }
          });
        }
        const regId = randomUUID();
        const { reg, batch } = await ownerDb.$transaction(async (tx) => {
          const createdReg = await tx.fundAccountBalanceRegistration.create({
            data: {
              id: regId,
              accountId: account.id,
              version: 1,
              kind: "opening",
              status: "confirmed",
              balanceYuan: params.balanceYuan,
              coveredExecutionIds: [],
              asOfDate: anchorDate,
              evidenceReference: `期初余额核对-${params.scopeKey}`,
              reconciliationNote: "期初核对",
              reason: "测试初始化期初余额",
              idempotencyKey: `opening-${params.scopeKey}-${suffix}`,
              payloadFingerprint: createHash("sha256")
                .update(`opening:${params.scopeKey}:${suffix}`)
                .digest("hex"),
              createdByUserId: finDirector.user.id,
              confirmedByUserId: finDirector.user.id,
              confirmedAt: new Date()
            }
          });
          const createdBatch = await tx.fundAccountSourceBatch.create({
            data: {
              registrationId: createdReg.id,
              lineNo: 1,
              amountYuan: params.balanceYuan,
              sourceStatus: "known",
              sourceName: params.sourceName,
              projectStatus: "company_daily",
              projectId: null
            }
          });
          return { reg: createdReg, batch: createdBatch };
        });
        return { account, reg, batch };
      };

      const compAcct = await seedRegisteredAccount({
        kind: "company",
        scopeKey: `company:${companyA.id}`,
        companyEntityId: companyA.id,
        balanceYuan: "50000.0000",
        sourceName: "公司自有资金期初"
      });
      const cashAcct = await seedRegisteredAccount({
        kind: "public_cash",
        scopeKey: "public_cash",
        companyEntityId: null,
        balanceYuan: "20000.0000",
        sourceName: "公共现金期初",
        custodianUserId: compDirector.user.id
      });

      const getLatestAccountState = async (accountId: string) => {
        const reg = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
          where: { accountId, status: "confirmed" },
          orderBy: { version: "desc" },
          include: { sources: { orderBy: { lineNo: "asc" } } }
        });
        return reg;
      };

      // -----------------------------------------------------------------------
      // 3. D11 Permission Boundaries
      // -----------------------------------------------------------------------
      expect(
        (
          await requestJson(ordinaryEmployee.token, "POST", "/outbound-loans", {
            borrowerKind: "person",
            borrowerName: "王五",
            amountYuan: "1000",
            preferredFundingChannel: "company",
            reason: "测试普通员工禁发起",
            idempotencyKey: randomUUID()
          })
        ).status
      ).toBe(403);
      expect(
        (await requestJson(ordinaryEmployee.token, "GET", "/outbound-loans/borrowers")).status
      ).toBe(403);
      expect(
        (await requestJson(accountant.token, "GET", "/outbound-loans/borrowers")).status
      ).toBe(200);
      expect(
        (
          await requestJson(accountant.token, "POST", "/outbound-loans", {
            borrowerKind: "person",
            borrowerName: "王五",
            amountYuan: "1000",
            preferredFundingChannel: "company",
            reason: "会计不可发起",
            idempotencyKey: randomUUID()
          })
        ).status
      ).toBe(403);

      // PM cannot initiate company-level or unauthorized projectB loan
      expect(
        (
          await requestJson(pmA.token, "POST", "/outbound-loans", {
            borrowerKind: "person",
            borrowerName: "包工头老张",
            amountYuan: "10000",
            preferredFundingChannel: "company",
            reason: "项目经理不得发起无项目出借",
            idempotencyKey: randomUUID()
          })
        ).status
      ).toBe(403);
      expect(
        (
          await requestJson(pmA.token, "POST", "/outbound-loans", {
            borrowerKind: "person",
            borrowerName: "包工头老张",
            projectId: projectB.id,
            amountYuan: "10000",
            preferredFundingChannel: "company",
            reason: "项目经理不得跨项目发起",
            idempotencyKey: randomUUID()
          })
        ).status
      ).toBe(403);

      // -----------------------------------------------------------------------
      // 4. Approval Flow: Project-linked 4-node (withdraw -> resubmit -> reject -> resubmit -> 4-node approve)
      //    and Company-level 3-node parallel check
      // -----------------------------------------------------------------------
      const companyLoanRes = await requestJson(compStaff.token, "POST", "/outbound-loans", {
        borrowerKind: "person",
        borrowerName: "外部个人李明",
        amountYuan: "3000",
        preferredFundingChannel: "company",
        reason: "公司层面临时周转借款",
        idempotencyKey: randomUUID()
      });
      expect(companyLoanRes.status).toBe(201);
      const companyLoanApproval = await ownerDb.approvalInstance.findUniqueOrThrow({
        where: { id: companyLoanRes.body.approvalInstanceId as string }
      });
      expect(companyLoanApproval.frozenNodes).toHaveLength(3);

      // PM creates projectA loan -> 4 parallel nodes
      const pmLoanRes = await requestJson(pmA.token, "POST", "/outbound-loans", {
        borrowerKind: "person",
        borrowerName: "包工头老张",
        projectId: projectA.id,
        amountYuan: "10000",
        expectedRepayOn: overdueDate,
        preferredFundingChannel: "company",
        reason: "项目A工班临时借款",
        idempotencyKey: randomUUID()
      });
      expect(pmLoanRes.status).toBe(201);
      const loanId = pmLoanRes.body.id as string;
      const round1 = await ownerDb.approvalInstance.findUniqueOrThrow({
        where: { id: pmLoanRes.body.approvalInstanceId as string }
      });
      expect(round1.frozenNodes).toHaveLength(4);

      // Withdraw & resubmit (revision 1 -> 2)
      const withdrawRes = await requestJson(
        pmA.token,
        "POST",
        `/outbound-loans/${loanId}/actions`,
        { action: "withdraw", expectedRevision: 1, reason: "修正金额" }
      );
      expect(withdrawRes.status).toBe(201);
      expect(withdrawRes.body.status).toBe("withdrawn");

      const resubmit1 = await requestJson(
        pmA.token,
        "POST",
        `/outbound-loans/${loanId}/resubmit`,
        {
          expectedRevision: 1,
          borrowerKind: "person",
          borrowerName: "包工头老张",
          projectId: projectA.id,
          amountYuan: "10000",
          expectedRepayOn: overdueDate,
          preferredFundingChannel: "company",
          reason: "项目A工班临时借款（重提）"
        }
      );
      expect(resubmit1.status).toBe(201);
      expect(resubmit1.body.status).toBe("approval_pending");
      expect(resubmit1.body.revision).toBe(2);

      // Reject by finance_director & resubmit (revision 2 -> 3)
      const rejectRes = await requestJson(
        finDirector.token,
        "POST",
        `/outbound-loans/${loanId}/actions`,
        { action: "reject", expectedRevision: 2, nodeIndex: 2, reason: "补充说明用途" }
      );
      expect(rejectRes.status).toBe(201);
      expect(rejectRes.body.status).toBe("rejected");

      const resubmit2 = await requestJson(
        pmA.token,
        "POST",
        `/outbound-loans/${loanId}/resubmit`,
        {
          expectedRevision: 2,
          borrowerKind: "person",
          borrowerName: "包工头老张",
          projectId: projectA.id,
          amountYuan: "10000",
          expectedRepayOn: overdueDate,
          preferredFundingChannel: "company",
          reason: "项目A工班临时借款（已补说明）"
        }
      );
      expect(resubmit2.status).toBe(201);
      expect(resubmit2.body.revision).toBe(3);

      // 4-node parallel approval (PM self-review requires password!)
      expect(
        (
          await requestJson(compDirector.token, "POST", `/outbound-loans/${loanId}/actions`, {
            action: "approve",
            expectedRevision: 3,
            nodeIndex: 0,
            reason: "综合同意"
          })
        ).status
      ).toBe(201);
      expect(
        (
          await requestJson(pmA.token, "POST", `/outbound-loans/${loanId}/actions`, {
            action: "approve",
            expectedRevision: 3,
            nodeIndex: 1,
            reason: "项目经理自审确认",
            confirmationPassword: password
          })
        ).status
      ).toBe(201);
      expect(
        (
          await requestJson(finDirector.token, "POST", `/outbound-loans/${loanId}/actions`, {
            action: "approve",
            expectedRevision: 3,
            nodeIndex: 2,
            reason: "财务同意"
          })
        ).status
      ).toBe(201);
      const finalApprove = await requestJson(
        chairman.token,
        "POST",
        `/outbound-loans/${loanId}/actions`,
        { action: "approve", expectedRevision: 3, nodeIndex: 3, reason: "董事长终审同意" }
      );
      expect(finalApprove.status).toBe(201);
      expect(finalApprove.body.status).toBe("approved_pending_disbursement");

      // -----------------------------------------------------------------------
      // 5. Disbursement Execution Authority, Partial & Cross-Pocket Disbursement,
      //    Attached Bank Fee Isolation, Concurrent Cap Guard, File Reuse Guard & Reversal Cascade
      // -----------------------------------------------------------------------
      // Chairman & Accountant blocked (403)
      expect(
        (
          await requestJson(chairman.token, "POST", `/outbound-loans/${loanId}/disbursements`, {
            scopeKey: compAcct.account.scopeKey,
            openingTreatment: "post_opening_deduct",
            expectedRegistrationId: compAcct.reg.id,
            amountYuan: "6000",
            paidOn: afterAnchorDate,
            paymentMethod: "银行转账",
            evidenceReference: "高管不可放款",
            sourceAllocations: [{ sourceBatchId: compAcct.batch.id, amountYuan: "6000" }],
            idempotencyKey: randomUUID()
          })
        ).status
      ).toBe(403);
      expect(
        (
          await requestJson(accountant.token, "POST", `/outbound-loans/${loanId}/disbursements`, {
            scopeKey: compAcct.account.scopeKey,
            openingTreatment: "post_opening_deduct",
            expectedRegistrationId: compAcct.reg.id,
            amountYuan: "6000",
            paidOn: afterAnchorDate,
            paymentMethod: "银行转账",
            evidenceReference: "会计不可放款",
            sourceAllocations: [{ sourceBatchId: compAcct.batch.id, amountYuan: "6000" }],
            idempotencyKey: randomUUID()
          })
        ).status
      ).toBe(403);

      // Finance director proxy without directorProxyReason -> 400
      expect(
        (
          await requestJson(finDirector.token, "POST", `/outbound-loans/${loanId}/disbursements`, {
            scopeKey: compAcct.account.scopeKey,
            openingTreatment: "post_opening_deduct",
            expectedRegistrationId: compAcct.reg.id,
            amountYuan: "6000",
            paidOn: afterAnchorDate,
            paymentMethod: "银行转账",
            evidenceReference: "无代办原因",
            sourceAllocations: [{ sourceBatchId: compAcct.batch.id, amountYuan: "6000" }],
            confirmationPassword: password,
            idempotencyKey: randomUUID()
          })
        ).status
      ).toBe(400);

      // Cashier cannot disburse from public_cash -> 403
      expect(
        (
          await requestJson(cashier.token, "POST", `/outbound-loans/${loanId}/disbursements`, {
            scopeKey: "public_cash",
            openingTreatment: "post_opening_deduct",
            expectedRegistrationId: cashAcct.reg.id,
            amountYuan: "4000",
            paidOn: afterAnchorDate,
            paymentMethod: "现金",
            evidenceReference: "出纳不可付公共现金",
            sourceAllocations: [{ sourceBatchId: cashAcct.batch.id, amountYuan: "4000" }],
            idempotencyKey: randomUUID()
          })
        ).status
      ).toBe(403);

      // 3-state date guard: beforeAnchorDate with post_opening_deduct -> 400
      expect(
        (
          await requestJson(cashier.token, "POST", `/outbound-loans/${loanId}/disbursements`, {
            scopeKey: compAcct.account.scopeKey,
            openingTreatment: "post_opening_deduct",
            expectedRegistrationId: compAcct.reg.id,
            amountYuan: "6000",
            paidOn: beforeAnchorDate,
            paymentMethod: "银行转账",
            evidenceReference: "日期早于核对日",
            sourceAllocations: [{ sourceBatchId: compAcct.batch.id, amountYuan: "6000" }],
            idempotencyKey: randomUUID()
          })
        ).status
      ).toBe(400);

      // Tranche 1: Cashier disburses 6000 from companyA WITH 15.00 yuan (1500 cents) attached bank fee
      const disb1Res = await requestJson(
        cashier.token,
        "POST",
        `/outbound-loans/${loanId}/disbursements`,
        {
          scopeKey: compAcct.account.scopeKey,
          openingTreatment: "post_opening_deduct",
          expectedRegistrationId: compAcct.reg.id,
          amountYuan: "6000",
          paidOn: afterAnchorDate,
          paymentMethod: "银行转账",
          evidenceReference: "银行回单-放款第1笔",
          sourceAllocations: [{ sourceBatchId: compAcct.batch.id, amountYuan: "6000" }],
          bankFeeCents: "1500",
          idempotencyKey: randomUUID()
        }
      );
      expect(disb1Res.status).toBe(201);
      const disb1Id = disb1Res.body.disbursementId as string;
      expect((disb1Res.body.loan as Record<string, unknown>).status).toBe("partially_disbursed");
      expect((disb1Res.body.loan as Record<string, unknown>).disbursedYuan).toBe("6000.0000");
      expect(disb1Res.body.attachedBankFee).toBeTruthy();

      // Verify companyA balance deducted 6000 + 15 = 6015 -> 43985.0000, while borrower principal is ONLY 6000.0000!
      const compAfterDisb1 = await getLatestAccountState(compAcct.account.id);
      expect(compAfterDisb1.balanceYuan?.toFixed(4)).toBe("43985.0000");

      // Upload private voucher & attach to disbursement 1
      const voucherUpload = await uploadPng(
        cashier.token,
        "/outbound-loans/disbursement-voucher-uploads",
        "disb1-voucher.png"
      );
      expect(voucherUpload.status).toBe(201);
      const voucherFileId = voucherUpload.body.id as string;
      expect(
        (
          await requestJson(
            cashier.token,
            "POST",
            `/outbound-loans/${loanId}/disbursements/${disb1Id}/voucher`,
            { voucherFileId }
          )
        ).status
      ).toBe(201);

      // Cross-table file reuse guard: reusing voucherFileId on an OutboundLoanRepayment must fail!
      const reuseAttempt = await requestJson(
        finDirector.token,
        "POST",
        "/outbound-loan-repayments",
        {
          borrowerKind: "person",
          borrowerName: "包工头老张",
          amountYuan: "500",
          receivedOn: beforeAnchorDate,
          receiptChannel: "external_channel",
          openingTreatment: "included_in_opening",
          externalChannelLabel: "历史外部收回",
          evidenceReference: "测试跨表复用拦截",
          evidenceFileId: voucherFileId,
          confirmationPassword: password,
          idempotencyKey: randomUUID()
        }
      );
      expect(reuseAttempt.status).toBeGreaterThanOrEqual(400);

      // Concurrent double-disbursement attempt (each 4000, remaining cap is 4000): at most 1 succeeds!
      const [conc1, conc2] = await Promise.all([
        requestJson(compDirector.token, "POST", `/outbound-loans/${loanId}/disbursements`, {
          scopeKey: "public_cash",
          openingTreatment: "post_opening_deduct",
          expectedRegistrationId: cashAcct.reg.id,
          amountYuan: "4000",
          paidOn: afterAnchorDate,
          paymentMethod: "现金",
          evidenceReference: "公共现金并发放款A",
          sourceAllocations: [{ sourceBatchId: cashAcct.batch.id, amountYuan: "4000" }],
          idempotencyKey: randomUUID()
        }),
        requestJson(finDirector.token, "POST", `/outbound-loans/${loanId}/disbursements`, {
          scopeKey: compAcct.account.scopeKey,
          openingTreatment: "post_opening_deduct",
          expectedRegistrationId: compAfterDisb1.id,
          amountYuan: "4000",
          paidOn: afterAnchorDate,
          paymentMethod: "银行转账",
          evidenceReference: "对公代办并发放款B",
          directorProxyReason: "出纳请假财务主管代办",
          confirmationPassword: password,
          sourceAllocations: [{ sourceBatchId: compAfterDisb1.sources[0]!.id, amountYuan: "4000" }],
          idempotencyKey: randomUUID()
        })
      ]);
      const succeededCount = [conc1, conc2].filter((r) => r.status === 201).length;
      expect(succeededCount).toBe(1);
      const loanAfterConc = await ownerDb.outboundLoan.findUniqueOrThrow({ where: { id: loanId } });
      expect(loanAfterConc.disbursedYuan.toFixed(4)).toBe("10000.0000");
      expect(loanAfterConc.status).toBe("disbursed");

      // Reverse tranche 1 (companyA + attached bank fee cascade reversal!)
      const compBeforeRevDisb1 = await getLatestAccountState(compAcct.account.id);
      const balanceBeforeRevDisb1 = Number(compBeforeRevDisb1.balanceYuan!.toFixed(4));
      const revDisb1Res = await requestJson(
        finDirector.token,
        "POST",
        `/outbound-loans/${loanId}/disbursements/${disb1Id}/reverse`,
        {
          idempotencyKey: randomUUID(),
          reason: "第1笔银行放款冲销重办",
          confirmationPassword: password,
          expectedRegistrationId: compBeforeRevDisb1.id
        }
      );
      expect(revDisb1Res.status).toBe(201);
      expect(revDisb1Res.body.status).toBe("partially_disbursed");
      expect(revDisb1Res.body.disbursedYuan).toBe("4000.0000");

      // Verify both principal (6000) AND attached bank fee (15) restored!
      const compAfterRevDisb1 = await getLatestAccountState(compAcct.account.id);
      expect(Number(compAfterRevDisb1.balanceYuan!.toFixed(4))).toBeCloseTo(
        balanceBeforeRevDisb1 + 6015,
        4
      );
      const reversedFee = await ownerDb.bankFeeRegistration.findUniqueOrThrow({
        where: {
          sourceBusinessType_sourceBusinessId: {
            sourceBusinessType: "outbound_loan_disbursement",
            sourceBusinessId: disb1Id
          }
        }
      });
      expect(reversedFee.status).toBe("reversed");

      // -----------------------------------------------------------------------
      // 6. Backfill 5-State Dual-Track, Attached Bank Fee, Rolling Repayment & Cross-Correction Block
      // -----------------------------------------------------------------------
      // External channel locks included_in_opening
      expect(
        (
          await requestJson(finDirector.token, "POST", "/outbound-loans/backfills", {
            borrowerKind: "person",
            borrowerName: "包工头老张",
            amountYuan: "2000",
            disbursedOn: beforeAnchorDate,
            fundingChannel: "external_channel",
            openingTreatment: "post_opening_deduct",
            externalChannelLabel: "旧账外部支付",
            reason: "历史旧账",
            evidenceReference: "旧借条",
            confirmationPassword: password,
            idempotencyKey: randomUUID()
          })
        ).status
      ).toBe(400);

      // Finance staff submits company post_opening_deduct backfill -> pending_review -> return -> resubmit -> confirm with bank fee
      const compBeforeBackfill = await getLatestAccountState(compAcct.account.id);
      const staffBackfillRes = await requestJson(
        cashier.token,
        "POST",
        "/outbound-loans/backfills",
        {
          borrowerKind: "person",
          borrowerName: "包工头老张",
          projectId: projectA.id,
          amountYuan: "5000",
          disbursedOn: afterAnchorDate,
          expectedRepayOn: overdueDate,
          fundingChannel: "company",
          openingTreatment: "post_opening_deduct",
          scopeKey: compAcct.account.scopeKey,
          reason: "线下紧急出借补录",
          evidenceReference: "回单BF-01",
          idempotencyKey: randomUUID()
        }
      );
      expect(staffBackfillRes.status).toBe(201);
      expect(staffBackfillRes.body.status).toBe("pending_review");
      const backfillId = staffBackfillRes.body.id as string;

      // Return by finance_director
      expect(
        (
          await requestJson(
            finDirector.token,
            "POST",
            `/outbound-loans/backfills/${backfillId}/return`,
            { expectedRevision: 1, returnReason: "补充借款说明" }
          )
        ).status
      ).toBe(201);

      // Resubmit by cashier (revision -> 2)
      const resubmitBf = await requestJson(
        cashier.token,
        "POST",
        `/outbound-loans/backfills/${backfillId}/resubmit`,
        {
          expectedRevision: 1,
          borrowerKind: "person",
          borrowerName: "包工头老张",
          projectId: projectA.id,
          amountYuan: "5000",
          disbursedOn: afterAnchorDate,
          expectedRepayOn: overdueDate,
          fundingChannel: "company",
          openingTreatment: "post_opening_deduct",
          scopeKey: compAcct.account.scopeKey,
          reason: "线下紧急出借补录（已补说明）",
          evidenceReference: "回单BF-01"
        }
      );
      expect(resubmitBf.status).toBe(201);
      expect(resubmitBf.body.revision).toBe(2);

      // Confirm by finance_director with password & attached bank fee (10.00 yuan = 1000 cents)
      const confirmBf = await requestJson(
        finDirector.token,
        "POST",
        `/outbound-loans/backfills/${backfillId}/confirm`,
        {
          expectedRevision: 2,
          reviewNote: "核对无误确认入账",
          confirmationPassword: password,
          expectedRegistrationId: compBeforeBackfill.id,
          sourceAllocations: [{ sourceBatchId: compBeforeBackfill.sources[0]!.id, amountYuan: "5000" }],
          bankFeeCents: "1000"
        }
      );
      expect(confirmBf.status).toBe(201);
      expect(confirmBf.body.status).toBe("confirmed");
      expect(confirmBf.body.attachedBankFee).toBeTruthy();

      // -----------------------------------------------------------------------
      // 7. Repayments: FIFO Preview, Third-Party Payer, Post-Opening Add Batch,
      //    Borrower Summary Overdue & Reversal + Batch Occupancy & Cross-Correction Blocks
      // -----------------------------------------------------------------------
      const borrowerKey = "person:包工头老张";
      // Current confirmed outbound principal for 包工头老张: 4000 (from approval disb) + 5000 (from backfill) = 9000
      const previewRes = await requestJson(
        finDirector.token,
        "GET",
        `/outbound-loan-repayments/borrower-preview?counterpartyKey=${encodeURIComponent(borrowerKey)}&amountYuan=10000`
      );
      expect(previewRes.status).toBe(200);
      expect(
        ((previewRes.body.ledger as Record<string, unknown>).summary as Record<string, unknown>)
          .totalPrincipalYuan
      ).toBe("9000.0000");
      expect((previewRes.body.preview as Record<string, unknown>).newlyAllocatedYuan).toBe(
        "9000.0000"
      );
      expect((previewRes.body.preview as Record<string, unknown>).newlyExcessYuan).toBe(
        "1000.0000"
      );

      // Check borrower summary shows overdue!
      const summariesRes = await requestJson(
        accountant.token,
        "GET",
        "/outbound-loans/borrowers?overdueOnly=true"
      );
      expect(summariesRes.status).toBe(200);
      const summaryItems = summariesRes.body.items as Array<Record<string, unknown>>;
      const zhangSummary = summaryItems.find((item) => item.counterpartyKey === borrowerKey);
      expect(zhangSummary).toBeTruthy();
      expect(zhangSummary!.isOverdue).toBe(true);
      expect(Number(zhangSummary!.overdueDays ?? zhangSummary!.maxOverdueDays)).toBeGreaterThanOrEqual(1);
      expect(zhangSummary!.netRemainingPrincipalYuan).toBe("9000.0000");

      // Submit repayment with third-party payer (company post_opening_add): cashier -> pending_review -> finDirector confirms
      const compBeforeRepay = await getLatestAccountState(compAcct.account.id);
      const repayCreateRes = await requestJson(cashier.token, "POST", "/outbound-loan-repayments", {
        borrowerKind: "person",
        borrowerName: "包工头老张",
        projectId: projectA.id,
        amountYuan: "3000",
        receivedOn: afterAnchorDate,
        receiptChannel: "company",
        openingTreatment: "post_opening_add",
        scopeKey: compAcct.account.scopeKey,
        thirdPartyPayerEnabled: true,
        actualPayerName: "老张家属代还账户",
        thirdPartyPayerBasis: "老张微信书面委托代还确认",
        evidenceReference: "收款回单HK-01",
        idempotencyKey: randomUUID()
      });
      expect(repayCreateRes.status).toBe(201);
      expect(repayCreateRes.body.status).toBe("pending_review");
      const repayId = repayCreateRes.body.id as string;

      const repayConfirmRes = await requestJson(
        finDirector.token,
        "POST",
        `/outbound-loan-repayments/${repayId}/confirm`,
        {
          expectedRevision: 1,
          reviewNote: "核对银行回单到账无误",
          confirmationPassword: password,
          expectedRegistrationId: compBeforeRepay.id
        }
      );
      expect(repayConfirmRes.status).toBe(201);
      expect(repayConfirmRes.body.status).toBe("confirmed");
      expect(repayConfirmRes.body.sourceBatchId).toBeTruthy();

      const compAfterRepay = await getLatestAccountState(compAcct.account.id);
      expect(Number(compAfterRepay.balanceYuan!.toFixed(4))).toBeCloseTo(
        Number(compBeforeRepay.balanceYuan!.toFixed(4)) + 3000,
        4
      );

      // Reversal of unused post_opening_add repayment succeeds & restores balance
      const revRepayRes = await requestJson(
        finDirector.token,
        "POST",
        `/outbound-loan-repayments/${repayId}/reverse`,
        {
          idempotencyKey: randomUUID(),
          reason: "误录金额冲销",
          confirmationPassword: password,
          expectedRegistrationId: compAfterRepay.id
        }
      );
      expect(revRepayRes.status).toBe(201);
      expect(revRepayRes.body.status).toBe("reversed");
      const compAfterRevRepay = await getLatestAccountState(compAcct.account.id);
      expect(compAfterRevRepay.balanceYuan?.toFixed(4)).toBe(
        compBeforeRepay.balanceYuan?.toFixed(4)
      );

      // Public cash post_opening_add repayment: finance_director -> 403, custodian -> 201
      const cashBeforeRepay = await getLatestAccountState(cashAcct.account.id);
      expect(
        (
          await requestJson(finDirector.token, "POST", "/outbound-loan-repayments", {
            borrowerKind: "person",
            borrowerName: "包工头老张",
            amountYuan: "1000",
            receivedOn: afterAnchorDate,
            receiptChannel: "public_cash",
            openingTreatment: "post_opening_add",
            scopeKey: "public_cash",
            expectedRegistrationId: cashBeforeRepay.id,
            evidenceReference: "财务主管不可直接加公共现金",
            confirmationPassword: password,
            idempotencyKey: randomUUID()
          })
        ).status
      ).toBe(403);

      const cashRepayRes = await requestJson(
        compDirector.token,
        "POST",
        "/outbound-loan-repayments",
        {
          borrowerKind: "person",
          borrowerName: "包工头老张",
          amountYuan: "1000",
          receivedOn: afterAnchorDate,
          receiptChannel: "public_cash",
          openingTreatment: "post_opening_add",
          scopeKey: "public_cash",
          expectedRegistrationId: cashBeforeRepay.id,
          evidenceReference: "现金收据XJ-01",
          confirmationPassword: password,
          idempotencyKey: randomUUID()
        }
      );
      expect(cashRepayRes.status).toBe(201);
      expect(cashRepayRes.body.status).toBe("confirmed");

      // Cross-correction reversal hard block on companyA backfill:
      // Perform a real confirmed `correction` via /fund-accounts/corrections -> /confirm,
      // then reversing prior backfillId MUST fail with 409 cross-correction block!
      const compLatestBeforeCorr = await getLatestAccountState(compAcct.account.id);
      const corrCreateRes = await requestJson(cashier.token, "POST", "/fund-accounts/corrections", {
        idempotencyKey: randomUUID(),
        scopeKey: compAcct.account.scopeKey,
        previousRegistrationId: compLatestBeforeCorr.id,
        asOfDate: todayChina,
        balanceYuan: compLatestBeforeCorr.balanceYuan!.toFixed(4),
        evidenceReference: "月度盘点更正",
        reconciliationNote: "盘点一致",
        reason: "触发跨correction冲销保护验证",
        sources: compLatestBeforeCorr.sources.map((src) => ({
          amountYuan: src.amountYuan.toFixed(4),
          sourceStatus: src.sourceStatus,
          sourceName: src.sourceName,
          projectStatus: src.projectStatus,
          projectId: src.projectId,
          previousSourceBatchId: src.id
        }))
      });
      expect(corrCreateRes.status).toBe(201);
      const corrRegId = corrCreateRes.body.id as string;

      const corrConfirmRes = await requestJson(
        finDirector.token,
        "POST",
        `/fund-accounts/registrations/${corrRegId}/confirm`,
        {
          idempotencyKey: randomUUID(),
          expectedApprovalInstanceId: corrCreateRes.body.approvalInstanceId,
          reviewNote: "核对同意",
          confirmationPassword: password
        }
      );
      expect(corrConfirmRes.status).toBe(201);

      const blockedReversalRes = await requestJson(
        finDirector.token,
        "POST",
        `/outbound-loans/backfills/${backfillId}/reverse`,
        {
          idempotencyKey: randomUUID(),
          reason: "尝试跨余额核对更正冲销",
          confirmationPassword: password,
          expectedRegistrationId: corrRegId
        }
      );
      expect(blockedReversalRes.status).toBe(409);
      expect(String(blockedReversalRes.body.message ?? "")).toContain("余额核对更正");

      // -----------------------------------------------------------------------
      // 9. P0 Visibility Intersection & D11 Privacy Regression
      // -----------------------------------------------------------------------
      // Non-global roles must NEVER bypass visibilityWhere via ?keyword= or ?entryMode=backfill
      const pmKeywordOtherRes = await requestJson(
        pmA.token,
        "GET",
        `/outbound-loans?keyword=${encodeURIComponent("外部个人李明")}`
      );
      expect(pmKeywordOtherRes.status).toBe(200);
      expect(pmKeywordOtherRes.body.items).toHaveLength(0);

      const pmKeywordSameBorrowerRes = await requestJson(
        pmA.token,
        "GET",
        `/outbound-loans?keyword=${encodeURIComponent("包工头老张")}`
      );
      expect(pmKeywordSameBorrowerRes.status).toBe(200);
      const pmMatchedItems = pmKeywordSameBorrowerRes.body.items as Array<{
        id: string;
        borrowerRollingSummary: unknown;
      }>;
      expect(pmMatchedItems.map((item) => item.id)).toEqual([loanId]);
      expect(pmMatchedItems[0]?.borrowerRollingSummary).toBeNull();

      const pmBackfillFilterRes = await requestJson(
        pmA.token,
        "GET",
        "/outbound-loans?entryMode=backfill"
      );
      expect(pmBackfillFilterRes.status).toBe(200);
      expect(pmBackfillFilterRes.body.items).toHaveLength(0);

      const compStaffKeywordOtherRes = await requestJson(
        compStaff.token,
        "GET",
        `/outbound-loans?keyword=${encodeURIComponent("包工头老张")}`
      );
      expect(compStaffKeywordOtherRes.status).toBe(200);
      expect(compStaffKeywordOtherRes.body.items).toHaveLength(0);

      const compStaffBackfillFilterRes = await requestJson(
        compStaff.token,
        "GET",
        "/outbound-loans?entryMode=backfill"
      );
      expect(compStaffBackfillFilterRes.status).toBe(200);
      expect(compStaffBackfillFilterRes.body.items).toHaveLength(0);

      // Direct detail access to backfill loan is 403 for pmA & compStaff
      expect((await requestJson(pmA.token, "GET", `/outbound-loans/${backfillId}`)).status).toBe(
        403
      );
      expect(
        (await requestJson(compStaff.token, "GET", `/outbound-loans/${backfillId}`)).status
      ).toBe(403);

      // D11 privacy: non-global roles get existingBorrowers=[] and borrowerRollingSummary=null
      const pmOptionsRes = await requestJson(pmA.token, "GET", "/outbound-loans/options");
      expect(pmOptionsRes.status).toBe(200);
      expect(pmOptionsRes.body.existingBorrowers).toEqual([]);

      const compStaffOptionsRes = await requestJson(
        compStaff.token,
        "GET",
        "/outbound-loans/options"
      );
      expect(compStaffOptionsRes.status).toBe(200);
      expect(compStaffOptionsRes.body.existingBorrowers).toEqual([]);

      const finOptionsRes = await requestJson(finDirector.token, "GET", "/outbound-loans/options");
      expect(finOptionsRes.status).toBe(200);
      expect((finOptionsRes.body.existingBorrowers as unknown[]).length).toBeGreaterThanOrEqual(1);

      const pmDetailRes = await requestJson(pmA.token, "GET", `/outbound-loans/${loanId}`);
      expect(pmDetailRes.status).toBe(200);
      expect(pmDetailRes.body.borrowerRollingSummary).toBeNull();

      const finDetailRes = await requestJson(finDirector.token, "GET", `/outbound-loans/${loanId}`);
      expect(finDetailRes.status).toBe(200);
      const finSummary = finDetailRes.body.borrowerRollingSummary as {
        counterpartyKey: string;
      } | null;
      expect(finSummary).not.toBeNull();
      expect(finSummary?.counterpartyKey).toBe("person:包工头老张");

      // Verify AuditLog captured sensitive outbound-loan actions without leaking password
      const auditRows = await ownerDb.auditLog.findMany({
        where: { businessType: { in: ["outbound_loan", "outbound_loan_repayment"] } }
      });
      expect(auditRows.length).toBeGreaterThanOrEqual(8);
      for (const row of auditRows) {
        expect(JSON.stringify(row.metadata ?? {})).not.toContain(password);
      }
    } finally {
      await app.close();
      await ownerDb.$disconnect();
    }
  },
  120_000
);
