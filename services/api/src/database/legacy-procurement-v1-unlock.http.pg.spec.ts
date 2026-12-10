import "reflect-metadata";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { createHash, randomUUID } from "node:crypto";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { PrismaService } from "./prisma.service";
import { createApiValidationPipe } from "../validation/api-validation";

const acceptance = process.env.LEGACY_PROCUREMENT_V1_UNLOCK_PG16_RUN === "1" ? test : test.skip;
const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=",
  "base64"
);

acceptance(
  "#677 real PG16 HTTP/SQL verification: V1 general procurement unlock/closure + V1 spot procurement direct_v2 multi-payment & debtor trigger",
  async () => {
    const runtimeUrl = new URL(process.env.DATABASE_URL ?? "");
    const ownerUrl = new URL(process.env.LEGACY_PROCUREMENT_V1_OWNER_URL ?? "");
    if (
      process.env.NODE_ENV !== "test" ||
      runtimeUrl.hostname !== "127.0.0.1" ||
      ownerUrl.hostname !== "127.0.0.1" ||
      runtimeUrl.pathname !== "/general_procurement" ||
      ownerUrl.pathname !== "/general_procurement" ||
      runtimeUrl.username !== "general_procurement_runtime" ||
      !runtimeUrl.port ||
      process.env.FILE_STORAGE_DRIVER !== "local" ||
      !process.env.FILE_STORAGE_ROOT
    ) {
      throw new Error("LEGACY_PROCUREMENT_V1_REQUIRES_ISOLATED_PG16");
    }

    const ownerDb = new PrismaClient({ datasources: { db: { url: ownerUrl.href } } });
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app: INestApplication = module.createNestApplication({ logger: ["error"] });
    try {
      app.getHttpAdapter().getInstance().set("json replacer", apiJsonReplacer);
      app.useGlobalPipes(createApiValidationPipe());
      await app.listen(0, "127.0.0.1");
      const base = await app.getUrl();
      const db = app.get(PrismaService);

      // 0. Prove NestJS runs under restricted non-superuser role
      const [identity] = await db.$queryRaw<Array<{ actor: string; superuser: boolean }>>`
        SELECT current_user::text AS actor,
               (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser
      `;
      expect(identity).toEqual({ actor: "general_procurement_runtime", superuser: false });

      const suffix = randomUUID().slice(0, 8);
      const password = `Pw-${randomUUID()}`;
      const passwordHash = await hash(password, 4);

      const project = await ownerDb.project.create({
        data: { code: `GP677-${suffix}`, name: "旧单解封真库验证项目", isActive: true }
      });
      const legacyCompany = await ownerDb.companyEntity.create({
        data: {
          name: `旧主体公司-${suffix}`,
          unifiedSocialCreditCode: `91530100L${suffix.toUpperCase()}01`,
          dataStatus: "complete",
          isActive: true
        }
      });
      const secondCompany = await ownerDb.companyEntity.create({
        data: {
          name: `切换付款主体公司-${suffix}`,
          unifiedSocialCreditCode: `91530100S${suffix.toUpperCase()}02`,
          dataStatus: "complete",
          isActive: true
        }
      });

      const roleSpecs: Array<{ key: string; name: string; projectScoped?: boolean }> = [
        { key: "employee", name: "经办员工", projectScoped: true },
        { key: "comprehensive_director", name: "综合部主管" },
        { key: "project_manager", name: "项目经理", projectScoped: true },
        { key: "finance_director", name: "财务主管" },
        { key: "finance_staff", name: "出纳" },
        { key: "deputy_general_manager", name: "副总经理" },
        { key: "chairman", name: "董事长" },
        { key: "material_staff", name: "项目物资员", projectScoped: true },
        { key: "material_director", name: "物资部主管" }
      ];

      const request = async (
        path: string,
        method = "GET",
        body?: unknown,
        token = ""
      ): Promise<{ status: number; body: Record<string, unknown> }> => {
        const headers: Record<string, string> = {};
        if (token) headers.authorization = `Bearer ${token}`;
        let payload: BodyInit | undefined;
        if (body instanceof FormData) {
          payload = body;
        } else if (body !== undefined) {
          headers["content-type"] = "application/json";
          payload = JSON.stringify(body);
        }
        const res = await fetch(`${base}${path}`, { method, headers, body: payload });
        const text = await res.text();
        let parsed: Record<string, unknown> = {};
        try {
          parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
        } catch {
          parsed = { raw: text };
        }
        return { status: res.status, body: parsed };
      }

      const users: Record<string, { id: string; phone: string; name: string; token: string }> = {};
      for (const [index, spec] of roleSpecs.entries()) {
        const phone = `189${String(20000000 + index * 97 + (Number.parseInt(suffix.slice(0, 4), 16) % 80)).slice(0, 8)}`;
        const user = await ownerDb.user.create({
          data: { name: `真库${spec.name}`, phone, passwordHash, mustChangePassword: false, isActive: true }
        });
        const pos = await ownerDb.position.upsert({
          where: { key: spec.key },
          update: {},
          create: { key: spec.key, name: spec.name }
        });
        await ownerDb.userPosition.create({
          data: { userId: user.id, positionId: pos.id, projectId: spec.projectScoped ? project.id : null }
        });
        const login = await request("/auth/login", "POST", { phone, password });
        expect(login.status).toBe(201);
        const token = (login.body.tokens as { accessToken: string }).accessToken;
        users[spec.key] = { id: user.id, phone, name: user.name, token };
        if (
          [
            "comprehensive_director",
            "project_manager",
            "finance_director",
            "deputy_general_manager",
            "chairman",
            "material_director"
          ].includes(spec.key)
        ) {
          const sig = new FormData();
          sig.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "sig.png");
          expect((await request("/me/signature/canvas", "POST", sig, token)).status).toBe(201);
        }
      }

      // Seed active construction enterprise assignment & project receipt for payment execution
      const affiliate = await ownerDb.businessParty.create({
        data: {
          name: `施工总包-${suffix}`,
          normalizedName: `aff677-${suffix}`,
          unifiedSocialCreditCode: `91530100A${suffix.toUpperCase()}03`,
          createdByUserId: users.chairman.id
        }
      });
      const affiliateVersion = await ownerDb.businessPartyVersion.create({
        data: {
          businessPartyId: affiliate.id,
          versionNo: 1,
          snapshot: { name: affiliate.name, unifiedSocialCreditCode: affiliate.unifiedSocialCreditCode },
          createdByUserId: users.chairman.id
        }
      });
      await ownerDb.projectAffiliateAssignment.create({
        data: {
          projectId: project.id,
          businessPartyId: affiliate.id,
          businessPartyVersionId: affiliateVersion.id,
          affiliateNameSnapshot: affiliate.name,
          affiliateCreditCodeSnapshot: affiliate.unifiedSocialCreditCode,
          effectiveFrom: new Date("2026-01-01"),
          changeReason: "#677 真库主数据",
          assignedByUserId: users.chairman.id
        }
      });
      const receiptFile = await ownerDb.fileObject.create({
        data: {
          bucket: "local-private",
          objectKey: `fixture/receipt-${randomUUID()}.pdf`,
          originalName: "项目到账凭据.pdf",
          mimeType: "application/pdf",
          sizeBytes: 128,
          uploadedByUserId: users.finance_staff.id,
          contentSha256: "b".repeat(64),
          storageStatus: "active"
        }
      });
      await ownerDb.projectReceipt.create({
        data: {
          projectId: project.id,
          receivedAt: new Date("2026-10-01"),
          amountCents: 500_000n,
          payerName: "项目业主",
          sourceType: "general_contractor_payment",
          voucherFileId: receiptFile.id,
          recordedByUserId: users.finance_staff.id
        }
      });

      // =========================================================================
      // SCENARIO A: Legacy V1 General Procurement (0.10 元, archived)
      // =========================================================================
      const gp = await ownerDb.generalProcurement.create({
        data: {
          code: `ZHCG-V1-${suffix}`,
          requestKey: randomUUID(),
          creationFingerprint: createHash("sha256").update(`gp677-${suffix}`).digest("hex"),
          requestProtocolVersion: 1,
          scope: "project",
          projectId: project.id,
          companyEntityId: legacyCompany.id,
          companyNameSnapshot: legacyCompany.name,
          applicantUserId: users.employee.id,
          applicantNameSnapshot: users.employee.name,
          category: "construction_tools",
          reason: "旧版 0.10 元工器具采购单",
          requestedAmountCents: 10n,
          status: "draft",
          revision: 1,
          submissions: []
        }
      });
      const gpPath = `/general-procurements/${gp.id}`;
      expect((await request(`${gpPath}/submission`, "POST", { revision: 1 }, users.employee.token)).status).toBe(201);
      for (const [idx, roleKey] of ["comprehensive_director", "project_manager", "chairman"].entries()) {
        expect(
          (await request(`${gpPath}/review`, "POST", { revision: 2 + idx, decision: "approve" }, users[roleKey].token)).status
        ).toBe(201);
      }
      const archForm = new FormData();
      archForm.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "v1-archive.png");
      const archUpload = await request(`${gpPath}/archive-file-uploads`, "POST", archForm, users.comprehensive_director.token);
      expect(archUpload.status).toBe(201);
      expect(
        (
          await request(
            `${gpPath}/archive`,
            "POST",
            { revision: 5, fileId: archUpload.body.id, note: "历史旧单已归档" },
            users.comprehensive_director.token
          )
        ).status
      ).toBe(201);

      // A1. Payment #1: 80.50 元 (> 0.10 元) switching to SECOND company entity
      const pay1 = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "incidental_expense",
          incidentalExpenseCategory: "procurement_construction_tools",
          generalProcurementId: gp.id,
          generalProcurementRequestKey: randomUUID(),
          paymentSubjectKind: "company",
          companyEntityId: secondCompany.id,
          projectId: project.id,
          reason: "旧单超额第一笔付款（切换主体公司）",
          requestedAmountCents: "8050",
          paymentMethod: "银行转账",
          payeeName: "昆明五金商行",
          payeeAccountName: "昆明五金商行",
          payeeBankName: "建设银行",
          payeeBankAccount: "6227001122334455"
        },
        users.comprehensive_director.token
      );
      expect(pay1).toMatchObject({ status: 201, body: { status: "draft", requestedAmountCents: "8050" } });

      // A2. Payment #2: 45.00 元 with pending subject by original applicant (employee)
      const pay2 = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "incidental_expense",
          incidentalExpenseCategory: "procurement_construction_tools",
          generalProcurementId: gp.id,
          generalProcurementRequestKey: randomUUID(),
          paymentSubjectKind: "pending",
          companyEntityId: null,
          projectId: project.id,
          reason: "旧单超额第二笔付款（待付款时确定）",
          requestedAmountCents: "4500",
          paymentMethod: "微信收款",
          payeeName: "现场配件店"
        },
        users.employee.token
      );
      expect(pay2).toMatchObject({ status: 201, body: { status: "draft", requestedAmountCents: "4500" } });

      // A3. Payment #3: 18.00 元 with public_cash subject
      const pay3 = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "incidental_expense",
          incidentalExpenseCategory: "procurement_construction_tools",
          generalProcurementId: gp.id,
          generalProcurementRequestKey: randomUUID(),
          paymentSubjectKind: "public_cash",
          companyEntityId: null,
          projectId: project.id,
          reason: "旧单超额第三笔付款（公共现金）",
          requestedAmountCents: "1800",
          paymentMethod: "现金收款",
          payeeName: "零配件摊位"
        },
        users.comprehensive_director.token
      );
      expect(pay3).toMatchObject({ status: 201, body: { status: "draft", requestedAmountCents: "1800" } });

      // A4. Employee advance reimbursement linked to V1 general procurement
      const advGp = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "reimbursement",
          generalProcurementId: gp.id,
          paymentSubjectKind: "pending",
          companyEntityId: null,
          projectId: project.id,
          applicantUserId: users.employee.id,
          reason: "员工垫付关联 V1 综合采购",
          requestedAmountYuan: "32.50",
          paymentMethod: "bank_transfer",
          payeeName: users.employee.name,
          lines: [
            {
              expenseCategory: "工器具采购",
              occurredOn: "2026-10-15",
              purpose: "手工具垫付",
              receiptCount: 1,
              amountYuan: "32.50",
              evidenceType: "invoice"
            }
          ]
        },
        users.employee.token
      );
      expect(advGp).toMatchObject({ status: 201, body: { status: "draft", requestedAmountCents: "3250" } });
      const pay2Id = pay2.body.id as string;
      const pay3Id = pay3.body.id as string;
      const advGpId = advGp.body.id as string;

      // A4b. P1-1: V1 GP detail hides canCancel on reimbursement draft & cancelPayment rejects it (409)
      const gpDetailBeforeClose = await request(gpPath, "GET", undefined, users.comprehensive_director.token);
      expect(gpDetailBeforeClose.status).toBe(200);
      expect(gpDetailBeforeClose.body.payments).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: advGpId, claimType: "reimbursement", canCancel: false }),
          expect.objectContaining({ id: pay2Id, claimType: "incidental_expense", canCancel: true })
        ])
      );
      expect(
        (
          await request(
            `${gpPath}/payments/${advGpId}/cancellation`,
            "POST",
            { reason: "综合主管不应可撤销员工垫付报销草稿" },
            users.comprehensive_director.token
          )
        ).status
      ).toBe(409);
      expect((await ownerDb.expenseClaim.findUniqueOrThrow({ where: { id: advGpId } })).status).toBe("draft");

      // A5. Submit pay1 -> approval_pending -> close blocked (409)
      const pay1Path = `/expense-claims/${pay1.body.id as string}`;
      expect((await request(`${pay1Path}/submission`, "POST", {}, users.comprehensive_director.token)).status).toBe(201);
      expect(
        (await request(`${gpPath}/close`, "POST", { revision: 6, reason: "有审批中应阻断" }, users.comprehensive_director.token)).status
      ).toBe(409);

      // A6. Approve pay1 across all 5 parallel duties -> approved_pending_payment
      for (const roleKey of ["comprehensive_director", "project_manager", "finance_director", "deputy_general_manager", "chairman"]) {
        const d = await request(pay1Path, "GET", undefined, users[roleKey].token);
        const approval = d.body.approval as { approvalInstanceId: string; actionableDuties: Array<{ index: number }> };
        const res = await request(
          `${pay1Path}/approval`,
          "POST",
          {
            decision: "approve",
            approvalInstanceId: approval.approvalInstanceId,
            approvalDutyIndex: approval.actionableDuties[0]!.index,
            ...(roleKey === "comprehensive_director"
              ? { selfReviewReason: "按采购单办理付款", confirmationPassword: password }
              : {})
          },
          users[roleKey].token
        );
        expect(res.status).toBe(201);
      }
      expect((await request(pay1Path, "GET", undefined, users.finance_staff.token)).body.status).toBe("approved_pending_payment");

      // A7. Tampering archiveNote on archived V1 row must STILL be rejected by PG trigger (23514)
      await expect(
        ownerDb.$executeRaw`UPDATE public."GeneralProcurement" SET "archiveNote" = '非法篡改' WHERE "id" = ${gp.id}`
      ).rejects.toThrow(/archived procurement cannot be changed|23514/);

      // A8. Manual closure: V1 archived -> closed (retains all 4 archive fields)
      const closedGp = await request(
        `${gpPath}/close`,
        "POST",
        { revision: 6, reason: "旧单采购全部完成" },
        users.comprehensive_director.token
      );
      expect(closedGp).toMatchObject({ status: 201, body: { status: "closed", revision: 7 } });
      const closedRow = await ownerDb.generalProcurement.findUniqueOrThrow({ where: { id: gp.id } });
      expect(closedRow).toMatchObject({
        status: "closed",
        archiveFileId: archUpload.body.id,
        archiveNote: "历史旧单已归档",
        closedByUserId: users.comprehensive_director.id
      });
      expect(closedRow.archivedAt).not.toBeNull();
      expect(closedRow.closedAt).not.toBeNull();

      // A9. After V1 closed: new payment blocked (409), existing approved pay1 STILL executes payment (201)!
      expect(
        (
          await request(
            "/expense-claims",
            "POST",
            {
              claimType: "incidental_expense",
              incidentalExpenseCategory: "procurement_construction_tools",
              generalProcurementId: gp.id,
              generalProcurementRequestKey: randomUUID(),
              paymentSubjectKind: "pending",
              companyEntityId: null,
              projectId: project.id,
              reason: "办结后不可新发起",
              requestedAmountCents: "1000",
              paymentMethod: "银行转账",
              payeeName: "供应商"
            },
            users.comprehensive_director.token
          )
        ).status
      ).toBe(409);

      const vForm = new FormData();
      vForm.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "voucher.png");
      const vUp = await request(`${pay1Path}/payment-voucher-file-uploads`, "POST", vForm, users.finance_staff.token);
      expect(vUp.status).toBe(201);
      const execAfterClose = await request(
        `${pay1Path}/payments`,
        "POST",
        {
          amountCents: "8050",
          paidAt: "2026-10-16",
          paymentMethod: "银行转账",
          voucherFileId: vUp.body.id,
          confirmationPassword: password
        },
        users.finance_staff.token
      );
      expect(execAfterClose).toMatchObject({ status: 201, body: { status: "paid", paidAmountCents: "8050" } });

      // A10. Direct SQL UPDATE/DELETE on closed V1 row must STILL be rejected by PG trigger (23514)
      await expect(
        ownerDb.$executeRaw`UPDATE public."GeneralProcurement" SET "reason" = '办结后篡改' WHERE "id" = ${gp.id}`
      ).rejects.toThrow(/closed procurement cannot be changed|23514/);
      await expect(
        ownerDb.$executeRaw`DELETE FROM public."GeneralProcurement" WHERE "id" = ${gp.id}`
      ).rejects.toThrow(/submitted procurement history cannot be deleted|23514/);

      // A11. P1-2: Retained drafts on closed V1 GP cannot be edited or submitted (HTTP 409 & PG 23514),
      // while cancelling (draft -> rejected) and voiding (draft -> voided) remain allowed.
      const pay2RowBeforeEdit = await ownerDb.expenseClaim.findUniqueOrThrow({ where: { id: pay2Id } });
      expect(
        (
          await request(
            `/expense-claims/${pay2Id}/draft`,
            "PATCH",
            {
              expectedUpdatedAt: pay2RowBeforeEdit.updatedAt.toISOString(),
              reason: "办结后不可编辑留存草稿",
              requestedAmountCents: "5000"
            },
            users.employee.token
          )
        ).status
      ).toBe(409);
      expect(
        (await request(`/expense-claims/${pay2Id}/submission`, "POST", {}, users.employee.token)).status
      ).toBe(409);
      await expect(
        ownerDb.$executeRaw`UPDATE public."ExpenseClaim" SET "requestedAmountCents" = 9999 WHERE "id" = ${pay2Id}`
      ).rejects.toThrow(/procurement payment source mismatch|23514/);
      await expect(
        ownerDb.$executeRaw`UPDATE public."ExpenseClaim" SET "status" = 'approval_pending' WHERE "id" = ${pay2Id}`
      ).rejects.toThrow(/procurement payment source mismatch|23514/);
      expect(
        (
          await request(
            `${gpPath}/payments/${pay2Id}/cancellation`,
            "POST",
            { reason: "采购已办结，撤销未提交付款草稿" },
            users.comprehensive_director.token
          )
        ).status
      ).toBe(201);
      expect((await ownerDb.expenseClaim.findUniqueOrThrow({ where: { id: pay2Id } })).status).toBe("rejected");
      await ownerDb.$executeRaw`UPDATE public."ExpenseClaim" SET "status" = 'voided' WHERE "id" = ${pay3Id}`;
      expect((await ownerDb.expenseClaim.findUniqueOrThrow({ where: { id: pay3Id } })).status).toBe("voided");

      // =========================================================================
      // SCENARIO B: Legacy V1 Spot Procurement (approved_in_progress + old draft)
      // =========================================================================
      const spot = await ownerDb.spotProcurement.create({
        data: {
          projectId: project.id,
          code: `LXCG-V1-${suffix}`,
          status: "approved_in_progress",
          applicantUserId: users.material_staff.id,
          handlerUserId: users.material_staff.id,
          approvedAmountCents: 1000n
        }
      });
      const spotVersion = await ownerDb.spotProcurementVersion.create({
        data: {
          procurementId: spot.id,
          versionNo: 1,
          requestProtocolVersion: 1,
          status: "approved",
          applicationDepartmentSnapshot: "项目工程部",
          applicationNameSnapshot: users.material_staff.name,
          purchaserNameSnapshot: users.material_staff.name,
          purchaserDepartmentNameSnapshot: "项目物资部",
          reason: "旧版零星材料采购",
          requestedArrivalAt: new Date("2026-10-10"),
          totalAmountCents: 1000n,
          handlerUserId: users.material_staff.id,
          createdByUserId: users.material_staff.id,
          submittedAt: new Date("2026-10-05"),
          approvedAt: new Date("2026-10-06")
        }
      });
      await ownerDb.spotProcurement.update({
        where: { id: spot.id },
        data: { currentVersionId: spotVersion.id }
      });
      await ownerDb.spotProcurementLine.create({
        data: {
          versionId: spotVersion.id,
          sortOrder: 1,
          materialName: "旧版膨胀螺栓",
          specification: "M10",
          unit: "盒",
          quantity: "2",
          unitPrice: "5",
          amountCents: 1000n
        }
      });
      // Seed an existing unsubmitted legacy draft payment (actualPurchaseBatchId = NULL, draftOrigin = auto_after_procurement_approval)
      await ownerDb.spotProcurementPayment.create({
        data: {
          projectId: project.id,
          procurementId: spot.id,
          procurementVersionId: spotVersion.id,
          code: `LXCG-V1-${suffix}-V1-P001`,
          status: "draft",
          draftOrigin: "auto_after_procurement_approval",
          approvalAmountCents: 0n,
          settlementAmountCents: 0n,
          companyPaymentAmountCents: 0n,
          supplierBalanceAmountCents: 0n,
          paidAmountCents: 0n,
          executedSupplierBalanceAmountCents: 0n,
          canceledAmountCents: 0n,
          canceledCompanyPaymentAmountCents: 0n,
          canceledSupplierBalanceAmountCents: 0n,
          handlerUserId: users.material_staff.id,
          createdByUserId: users.material_staff.id
        }
      });

      // B1. Verify detail exposes create_direct_payment and close_procurement on V1
      const spotDetail = await request(`/spot-procurements/${spot.id}`, "GET", undefined, users.material_staff.token);
      expect(spotDetail.status).toBe(200);
      const actions = spotDetail.body.availableActions as Array<{ key: string; enabled: boolean }>;
      expect(actions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: "create_direct_payment", enabled: true }),
          expect.objectContaining({ key: "close_procurement", enabled: true })
        ])
      );

      // B2. Direct V2 Payment #1 with COMPANY payer & immediate submit (proves #5 index & #6 debtor trigger!)
      const spotPay1 = await request(
        `/spot-procurements/${spot.id}/payments`,
        "POST",
        {
          requestedAmountCents: "25000",
          paymentType: "company_direct",
          merchantName: "昆明建材五金行",
          payeeName: "昆明建材五金行",
          payerAccountKind: "company",
          payerCompanyEntityId: legacyCompany.id,
          paymentMethods: ["bank_transfer"],
          channels: [
            {
              channelType: "bank_transfer",
              isPrimary: true,
              accountName: "昆明建材五金行",
              bankName: "中国建设银行",
              accountNumber: "6227008899001122"
            }
          ],
          actualLines: [
            { materialName: "旧版膨胀螺栓", specification: "M10", unit: "盒", quantity: "15", unitPrice: "16.67", amountCents: "25000" }
          ],
          submitImmediately: true
        },
        users.material_staff.token
      );
      expect(spotPay1).toMatchObject({ status: 201, body: { status: "approval_pending", settlementAmountCents: "25000" } });
      const spotPay1Id = spotPay1.body.id as string;
      const spotPay1BeforeApproval = await ownerDb.spotProcurementPayment.findUniqueOrThrow({ where: { id: spotPay1Id } });
      expect(spotPay1BeforeApproval.originalDebtorCompanyId).toBeNull();

      // Helper to approve all parallel nodes on a spot payment
      const approveSpotPayment = async (paymentId: string) => {
        for (let round = 0; round < 10; round += 1) {
          let acted = false;
          for (const roleKey of ["comprehensive_director", "material_director", "project_manager", "finance_director", "deputy_general_manager", "chairman"]) {
            const d = await request(`/spot-procurement-payments/${paymentId}`, "GET", undefined, users[roleKey].token);
            if (d.status !== 200) continue;
            const p = d.body.payment as { status?: string };
            if (p?.status === "approved_pending_payment") return;
            const avail = (d.body.availableActions as Array<{ key: string; enabled: boolean }> | undefined) ?? [];
            if (!avail.some((a) => a.key === "review_approval" && a.enabled)) continue;
            const rev = await request(
              `/spot-procurement-payments/${paymentId}/approval`,
              "POST",
              { decision: "approve", comment: "同意" },
              users[roleKey].token
            );
            expect(rev.status).toBe(201);
            acted = true;
            if (rev.body.status === "approved_pending_payment") return;
          }
          if (!acted) break;
        }
      }

      await approveSpotPayment(spotPay1Id);
      const spotPay1Approved = await ownerDb.spotProcurementPayment.findUniqueOrThrow({ where: { id: spotPay1Id } });
      expect(spotPay1Approved).toMatchObject({
        status: "approved_pending_payment",
        payerCompanyEntityId: legacyCompany.id,
        originalDebtorCompanyId: legacyCompany.id,
        originalDebtorCompanyName: legacyCompany.name
      });
      expect(spotPay1Approved.originalDebtorApprovalId).not.toBeNull();

      // B3. Direct V2 Payment #2: draft -> updateDraft switching to SECOND company -> submit -> approve (proves #5 & #6!)
      const spotPay2 = await request(
        `/spot-procurements/${spot.id}/payments`,
        "POST",
        {
          requestedAmountCents: "30000",
          paymentType: "company_direct",
          merchantName: "第二家建材商",
          payeeName: "第二家建材商",
          payerAccountKind: "pending",
          paymentMethods: ["bank_transfer"],
          channels: [
            {
              channelType: "bank_transfer",
              isPrimary: true,
              accountName: "第二家建材商",
              bankName: "工商银行",
              accountNumber: "6222029988776655"
            }
          ],
          actualLines: [
            { materialName: "加购角钢", specification: "40x40", unit: "根", quantity: "20", unitPrice: "15", amountCents: "30000" }
          ],
          submitImmediately: false
        },
        users.material_staff.token
      );
      expect(spotPay2).toMatchObject({ status: 201, body: { status: "draft", settlementAmountCents: "30000" } });
      const spotPay2Id = spotPay2.body.id as string;

      const spotPay2Patched = await request(
        `/spot-procurement-payments/${spotPay2Id}/draft`,
        "PATCH",
        {
          paymentType: "company_direct",
          merchantName: "第二家建材商",
          payeeName: "第二家建材商",
          payerAccountKind: "company",
          payerCompanyEntityId: secondCompany.id,
          requestedAmountCents: "32000",
          paymentMethods: ["bank_transfer"],
          channels: [
            {
              channelType: "bank_transfer",
              isPrimary: true,
              accountName: "第二家建材商",
              bankName: "工商银行",
              accountNumber: "6222029988776655"
            }
          ]
        },
        users.material_staff.token
      );
      expect(spotPay2Patched).toMatchObject({ status: 200, body: { status: "draft", settlementAmountCents: "32000" } });

      expect((await request(`/spot-procurement-payments/${spotPay2Id}/submission`, "POST", {}, users.material_staff.token)).status).toBe(201);
      // Close blocked while spotPay2 is approval_pending
      expect((await request(`/spot-procurements/${spot.id}/close`, "POST", { reason: "审批中应阻断" }, users.material_staff.token)).status).toBe(409);
      await approveSpotPayment(spotPay2Id);
      const spotPay2Approved = await ownerDb.spotProcurementPayment.findUniqueOrThrow({ where: { id: spotPay2Id } });
      expect(spotPay2Approved).toMatchObject({
        status: "approved_pending_payment",
        originalDebtorCompanyId: secondCompany.id,
        originalDebtorCompanyName: secondCompany.name
      });

      // B4. Prove legacy single-draft non-batch unique index STILL rejects a 2nd legacy non-direct_v2 draft (23505)
      await expect(
        ownerDb.spotProcurementPayment.create({
          data: {
            projectId: project.id,
            procurementId: spot.id,
            procurementVersionId: spotVersion.id,
            code: `LXCG-V1-${suffix}-V1-DUP`,
            status: "draft",
            draftOrigin: "manual_recreate",
            approvalAmountCents: 0n,
            settlementAmountCents: 0n,
            companyPaymentAmountCents: 0n,
            supplierBalanceAmountCents: 0n,
            paidAmountCents: 0n,
            executedSupplierBalanceAmountCents: 0n,
            canceledAmountCents: 0n,
            canceledCompanyPaymentAmountCents: 0n,
            canceledSupplierBalanceAmountCents: 0n,
            handlerUserId: users.material_staff.id,
            createdByUserId: users.material_staff.id
          }
        })
      ).rejects.toThrow(/SpotProcurementPayment_one_current_per_procurement_non_batch|Unique constraint/);

      // B5. Employee advance reimbursement linked to V1 spot procurement
      const selectableSpot = await request(
        `/expense-claims/selectable-procurements?projectId=${encodeURIComponent(project.id)}`,
        "GET",
        undefined,
        users.employee.token
      );
      expect(selectableSpot.status).toBe(200);
      expect(selectableSpot.body.items).toEqual(
        expect.arrayContaining([expect.objectContaining({ kind: "spot_material", id: spot.id })])
      );
      const advSpot = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "reimbursement",
          spotProcurementId: spot.id,
          paymentSubjectKind: "pending",
          companyEntityId: null,
          projectId: project.id,
          applicantUserId: users.employee.id,
          reason: "员工垫付关联 V1 零星材料采购",
          requestedAmountYuan: "48.00",
          paymentMethod: "bank_transfer",
          payeeName: users.employee.name,
          lines: [
            {
              expenseCategory: "零星材料",
              occurredOn: "2026-10-15",
              purpose: "零星辅材垫付",
              receiptCount: 1,
              amountYuan: "48.00",
              evidenceType: "invoice"
            }
          ]
        },
        users.employee.token
      );
      expect(advSpot).toMatchObject({ status: 201, body: { status: "draft", requestedAmountCents: "4800" } });

      // B6. Manual close V1 spot procurement (succeeds even with unsubmitted legacy draft still present!)
      const closedSpot = await request(
        `/spot-procurements/${spot.id}/close`,
        "POST",
        { reason: "旧版零星材料采购全部完成" },
        users.material_staff.token
      );
      expect(closedSpot).toMatchObject({ status: 201, body: { status: "closed" } });

      // B7. P1-2 & P2-1: Retained reimbursement draft on closed V1 spot procurement cannot be edited or submitted (HTTP 409 & PG 23514),
      // while voiding (draft -> voided) remains allowed.
      const advSpotId = advSpot.body.id as string;
      const advSpotRow = await ownerDb.expenseClaim.findUniqueOrThrow({ where: { id: advSpotId } });
      expect(
        (
          await request(
            `/expense-claims/${advSpotId}/draft`,
            "PATCH",
            {
              expectedUpdatedAt: advSpotRow.updatedAt.toISOString(),
              reason: "零采办结后不可修改报销草稿"
            },
            users.employee.token
          )
        ).status
      ).toBe(409);
      expect(
        (await request(`/expense-claims/${advSpotId}/submission`, "POST", {}, users.employee.token)).status
      ).toBe(409);
      await expect(
        ownerDb.$executeRaw`UPDATE public."ExpenseClaim" SET "requestedAmountCents" = 5000 WHERE "id" = ${advSpotId}`
      ).rejects.toThrow(/spot procurement reimbursement source mismatch|23514/);
      await expect(
        ownerDb.$executeRaw`UPDATE public."ExpenseClaim" SET "status" = 'approval_pending' WHERE "id" = ${advSpotId}`
      ).rejects.toThrow(/spot procurement reimbursement source mismatch|23514/);
      await ownerDb.$executeRaw`UPDATE public."ExpenseClaim" SET "status" = 'voided' WHERE "id" = ${advSpotId}`;
      expect((await ownerDb.expenseClaim.findUniqueOrThrow({ where: { id: advSpotId } })).status).toBe("voided");
    } finally {
      await app.close();
      await ownerDb.$disconnect();
    }
  },
  180_000
);
