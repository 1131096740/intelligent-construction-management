import "reflect-metadata";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import * as ExcelJS from "exceljs";
import { randomUUID } from "node:crypto";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { PrismaService } from "../database/prisma.service";
import { createApiValidationPipe } from "../validation/api-validation";

const acceptance =
  process.env.EPIC707_PHASE1_PG16_RUN === "1" ? test : test.skip;

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=",
  "base64"
);

acceptance(
  "#708 M1 real PG16 HTTP/SQL verification: merged procurement links, DB triggers, proxy, self-review, auto-closure & ACL",
  async () => {
    const runtimeUrl = new URL(process.env.DATABASE_URL ?? "");
    const ownerUrl = new URL(process.env.EPIC707_OWNER_DATABASE_URL ?? "");
    if (
      process.env.NODE_ENV !== "test" ||
      runtimeUrl.hostname !== "127.0.0.1" ||
      ownerUrl.hostname !== "127.0.0.1" ||
      !runtimeUrl.port ||
      process.env.FILE_STORAGE_DRIVER !== "local" ||
      !process.env.FILE_STORAGE_ROOT
    ) {
      throw new Error("EPIC707_PHASE1_REQUIRES_ISOLATED_PG16");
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

      // 0. Prove NestJS runs as jiangkong_runtime (non-superuser) and cannot DELETE ExpenseClaimProcurementLink
      const [identity] = await db.$queryRaw<Array<{ actor: string; superuser: boolean }>>`
        SELECT current_user::text AS actor,
               (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser
      `;
      expect(identity).toEqual({ actor: "jiangkong_runtime", superuser: false });
      await expect(
        db.$executeRawUnsafe(`DELETE FROM public."ExpenseClaimProcurementLink" WHERE 1=0`)
      ).rejects.toThrow(/permission denied|拒绝了权限/i);

      const suffix = randomUUID().slice(0, 8);
      const password = `Pw-${randomUUID()}`;
      const passwordHash = await hash(password, 4);

      const project = await ownerDb.project.create({
        data: { code: `EP707-${suffix}`, name: `合并报销真库项目-${suffix}`, isActive: true }
      });
      const company = await ownerDb.companyEntity.create({
        data: {
          name: `测试主体-${suffix}`,
          unifiedSocialCreditCode: `91530100E${suffix.toUpperCase()}01`,
          dataStatus: "complete",
          isActive: true
        }
      });

      const roleSpecs = [
        { key: "employee", name: "普通员工", projectScoped: true },
        { key: "comprehensive_staff", name: "综合员", projectScoped: false },
        { key: "comprehensive_director", name: "综合部主管", projectScoped: false },
        { key: "project_manager", name: "项目经理", projectScoped: true },
        { key: "finance_director", name: "财务主管", projectScoped: false },
        { key: "deputy_general_manager", name: "副总经理", projectScoped: false },
        { key: "chairman", name: "董事长", projectScoped: false },
        { key: "material_staff", name: "项目物资员", projectScoped: true },
        { key: "material_director", name: "物资部主管", projectScoped: false }
      ];

      const request = async (
        path: string,
        method = "GET",
        body?: unknown,
        token = ""
      ): Promise<{ status: number; body: Record<string, unknown>; rawText?: string }> => {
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
        return { status: res.status, body: parsed, rawText: text };
      };

      const users: Record<string, { id: string; phone: string; name: string; token: string }> = {};
      for (const [index, spec] of roleSpecs.entries()) {
        const phone = `186${String(10000000 + index * 113 + (Number.parseInt(suffix.slice(0, 4), 16) % 90)).slice(0, 8)}`;
        const user = await ownerDb.user.create({
          data: { name: `测${spec.name}`, phone, passwordHash, mustChangePassword: false, isActive: true }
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
            "chairman"
          ].includes(spec.key)
        ) {
          const sig = new FormData();
          sig.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "sig.png");
          expect((await request("/me/signature/canvas", "POST", sig, token)).status).toBe(201);
        }
      }

      // Give finance_director employee project membership so they can also be proxied if needed, or dual-role test
      const empPos = await ownerDb.position.findUniqueOrThrow({ where: { key: "employee" } });
      await ownerDb.userPosition.create({
        data: { userId: users.finance_director.id, positionId: empPos.id, projectId: project.id }
      });

      // Seed active construction enterprise assignment required before project operating fact confirmation
      const affiliate = await ownerDb.businessParty.create({
        data: {
          name: `施工总包-${suffix}`,
          normalizedName: `aff707-${suffix}`,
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
          changeReason: "#708 真库施工企业配置",
          assignedByUserId: users.chairman.id
        }
      });

      // Seed GP V2 + GP V1 archived + SP V2 + SP V1 with untouched placeholder
      const gpV2 = await ownerDb.generalProcurement.create({
        data: {
          code: `ZHCG-V2-${suffix}`,
          requestKey: randomUUID(),
          creationFingerprint: `fp-${randomUUID()}`,
          projectId: project.id,
          companyEntityId: company.id,
          companyNameSnapshot: company.name,
          applicantUserId: users.employee.id,
          applicantNameSnapshot: users.employee.name,
          category: "office_supplies",
          reason: "合并办公采购",
          estimatedAmount: "200.0000",
          lines: [
            {
              id: randomUUID(),
              name: "A4打印纸",
              specification: "70g",
              unit: "箱",
              quantity: "2",
              unitPrice: "100",
              estimatedAmount: "200",
              requiredOn: null,
              note: null
            }
          ],
          requestProtocolVersion: 2,
          scope: "project",
          status: "approved_pending_procurement"
        }
      });
      const gpV1ArchiveFile = await ownerDb.fileObject.create({
        data: {
          bucket: "local-private",
          objectKey: `fixture/gp-v1-archive-${randomUUID()}.png`,
          originalName: "gp-v1-archive.png",
          mimeType: "image/png",
          sizeBytes: 68,
          uploadedByUserId: users.comprehensive_director.id,
          contentSha256: "a".repeat(64),
          storageStatus: "active"
        }
      });
      const gpV1 = await ownerDb.generalProcurement.create({
        data: {
          code: `ZHCG-V1-${suffix}`,
          requestKey: randomUUID(),
          creationFingerprint: `fp-${randomUUID()}`,
          projectId: project.id,
          companyEntityId: company.id,
          companyNameSnapshot: company.name,
          applicantUserId: users.employee.id,
          applicantNameSnapshot: users.employee.name,
          category: "office_supplies",
          reason: "旧版归档采购",
          requestedAmountCents: 10000n,
          requestProtocolVersion: 1,
          scope: "project",
          status: "archived",
          archivedAt: new Date("2026-12-08T01:00:00.000Z"),
          archivedByUserId: users.comprehensive_director.id,
          archiveFileId: gpV1ArchiveFile.id,
          archiveNote: "历史归档"
        }
      });

      const spV2 = await ownerDb.spotProcurement.create({
        data: {
          projectId: project.id,
          code: `LXCG-V2-${suffix}`,
          applicantUserId: users.material_staff.id,
          handlerUserId: users.material_staff.id,
          status: "approved_in_progress"
        }
      });
      const spV2Ver = await ownerDb.spotProcurementVersion.create({
        data: {
          procurementId: spV2.id,
          versionNo: 1,
          requestProtocolVersion: 2,
          status: "approved",
          reason: "V2 零星材料采购",
          estimatedTotalAmount: "150.0000",
          handlerUserId: users.material_staff.id,
          applicationDepartmentSnapshot: "工程部",
          applicationNameSnapshot: users.material_staff.name,
          purchaserNameSnapshot: users.material_staff.name,
          purchaserDepartmentNameSnapshot: "物资部",
          createdByUserId: users.material_staff.id,
          submittedAt: new Date("2026-12-10T01:00:00.000Z"),
          approvedAt: new Date("2026-12-10T02:00:00.000Z")
        }
      });
      await ownerDb.spotProcurement.update({
        where: { id: spV2.id },
        data: { currentVersionId: spV2Ver.id }
      });
      await ownerDb.spotProcurementLine.create({
        data: {
          versionId: spV2Ver.id,
          sortOrder: 1,
          materialName: "扎带",
          specification: "30cm",
          unit: "包",
          quantity: "3",
          unitPrice: "50",
          amountCents: 15000n
        }
      });

      const spV1 = await ownerDb.spotProcurement.create({
        data: {
          projectId: project.id,
          code: `LXCG-V1-${suffix}`,
          applicantUserId: users.material_staff.id,
          handlerUserId: users.material_staff.id,
          approvedAmountCents: 10000n,
          status: "approved_in_progress"
        }
      });
      const spV1Ver = await ownerDb.spotProcurementVersion.create({
        data: {
          procurementId: spV1.id,
          versionNo: 1,
          requestProtocolVersion: 1,
          status: "approved",
          reason: "V1 零星材料采购",
          totalAmountCents: 10000n,
          handlerUserId: users.material_staff.id,
          applicationDepartmentSnapshot: "工程部",
          applicationNameSnapshot: users.material_staff.name,
          purchaserNameSnapshot: users.material_staff.name,
          purchaserDepartmentNameSnapshot: "物资部",
          createdByUserId: users.material_staff.id,
          submittedAt: new Date("2026-12-09T01:00:00.000Z"),
          approvedAt: new Date("2026-12-09T02:00:00.000Z")
        }
      });
      await ownerDb.spotProcurement.update({
        where: { id: spV1.id },
        data: { currentVersionId: spV1Ver.id }
      });
      await ownerDb.spotProcurementLine.create({
        data: {
          versionId: spV1Ver.id,
          sortOrder: 1,
          materialName: "膨胀螺栓",
          specification: "M10",
          unit: "盒",
          quantity: "10",
          unitPrice: "10",
          amountCents: 10000n
        }
      });
      const spV1Placeholder = await ownerDb.spotProcurementPayment.create({
        data: {
          projectId: project.id,
          procurementId: spV1.id,
          procurementVersionId: spV1Ver.id,
          code: `LXCG-V1-${suffix}-P1`,
          status: "draft",
          draftOrigin: "auto_after_procurement_approval",
          settlementAmountCents: 0n,
          companyPaymentAmountCents: 0n,
          supplierBalanceAmountCents: 0n,
          approvalAmountCents: 0n,
          paidAmountCents: 0n,
          executedSupplierBalanceAmountCents: 0n,
          canceledAmountCents: 0n,
          canceledCompanyPaymentAmountCents: 0n,
          canceledSupplierBalanceAmountCents: 0n,
          handlerUserId: users.material_staff.id,
          createdByUserId: users.material_staff.id
        }
      });

      // 1. Create options shows canProxyProcurementReimbursement true for comprehensive_staff, false for employee
      const staffOpts = await request("/expense-claims/create-options", "GET", undefined, users.comprehensive_staff.token);
      expect(staffOpts.status).toBe(200);
      expect(staffOpts.body.canProxyProcurementReimbursement).toBe(true);
      const empOpts = await request("/expense-claims/create-options", "GET", undefined, users.employee.token);
      expect(empOpts.status).toBe(200);
      expect(empOpts.body.canProxyProcurementReimbursement).toBe(false);

      // 2. Non-comprehensive employee cannot proxy; no_account proxy is rejected
      const forbiddenProxy = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "reimbursement",
          generalProcurementIds: [gpV2.id],
          projectId: project.id,
          paymentSubjectKind: "company",
          companyEntityId: company.id,
          applicantUserId: users.finance_director.id,
          reason: "越权代填",
          requestedAmountCents: "10000",
          lines: [
            {
              expenseCategory: "办公用品",
              occurredOn: "2026-12-11",
              purpose: "纸张",
              receiptCount: 1,
              amountCents: "10000",
              evidenceType: "invoice"
            }
          ]
        },
        users.employee.token
      );
      expect(forbiddenProxy.status).toBe(403);

      const noAccountProxy = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "reimbursement",
          generalProcurementIds: [gpV2.id],
          projectId: project.id,
          paymentSubjectKind: "company",
          companyEntityId: company.id,
          applicantName: "无账号员工",
          reason: "无账号代填应被拒",
          requestedAmountCents: "10000",
          lines: [
            {
              expenseCategory: "办公用品",
              occurredOn: "2026-12-11",
              purpose: "纸张",
              receiptCount: 1,
              amountCents: "10000",
              evidenceType: "invoice"
            }
          ]
        },
        users.comprehensive_staff.token
      );
      expect(noAccountProxy.status).toBe(400);

      // 3. Comprehensive_staff proxies merged GP claim (GP V2 + GP V1) for finance_director -> verify legacy columns cleared & link rows exist
      const createGpDraft = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "reimbursement",
          generalProcurementIds: [gpV2.id, gpV1.id],
          closeProcurementOnApprove: true,
          projectId: project.id,
          paymentSubjectKind: "company",
          companyEntityId: company.id,
          applicantUserId: users.finance_director.id,
          reason: "综合部代填合并报销 GP",
          requestedAmountCents: "25000",
          lines: [
            {
              expenseCategory: "办公用品",
              occurredOn: "2026-12-11",
              purpose: "办公耗材",
              receiptCount: 2,
              amountCents: "25000",
              evidenceType: "invoice"
            }
          ]
        },
        users.comprehensive_staff.token
      );
      expect(createGpDraft.status).toBe(201);
      const gpClaimId = String(createGpDraft.body.id);
      const dbGpClaim = await ownerDb.expenseClaim.findUniqueOrThrow({ where: { id: gpClaimId } });
      expect(dbGpClaim.linkedProcurementKind).toBe("general");
      expect(dbGpClaim.generalProcurementId).toBeNull();
      expect(dbGpClaim.spotProcurementId).toBeNull();

      // Upload an invoice attachment on the draft, then test delete unsubmitted draft cascades via GUC!
      const draftToDelete = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "reimbursement",
          spotProcurementIds: [spV2.id],
          projectId: project.id,
          paymentSubjectKind: "company",
          companyEntityId: company.id,
          reason: "待删除草稿",
          requestedAmountCents: "5000",
          lines: [
            {
              expenseCategory: "零星材料",
              occurredOn: "2026-12-11",
              purpose: "螺丝",
              receiptCount: 1,
              amountCents: "5000",
              evidenceType: "invoice"
            }
          ]
        },
        users.employee.token
      );
      expect(draftToDelete.status).toBe(201);
      const delClaimId = String(draftToDelete.body.id);
      const delDetail = await request(`/expense-claims/${delClaimId}`, "GET", undefined, users.employee.token);
      const delRes = await request(
        `/expense-claims/${delClaimId}/draft-deletion`,
        "POST",
        { expectedUpdatedAt: delDetail.body.updatedAt },
        users.employee.token
      );
      expect(delRes.status).toBe(201);
      expect(await ownerDb.expenseClaimProcurementLink.count({ where: { expenseClaimId: delClaimId } })).toBe(0);

      // Verify SP V1 placeholder edit is blocked while spV1 is linked to a reimbursement, and selectable-procurements excludes occupied GP V2/GP V1
      const createSpMerged = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "reimbursement",
          spotProcurementIds: [spV2.id, spV1.id],
          closeProcurementOnApprove: true,
          projectId: project.id,
          paymentSubjectKind: "company",
          companyEntityId: company.id,
          reason: "合并报销零星采购 SP V2 + V1",
          requestedAmountCents: "30000",
          lines: [
            {
              expenseCategory: "零星材料",
              occurredOn: "2026-12-11",
              purpose: "五金建材",
              receiptCount: 2,
              amountCents: "30000",
              evidenceType: "invoice"
            }
          ]
        },
        users.employee.token
      );
      expect(createSpMerged.status).toBe(201);
      const spClaimId = String(createSpMerged.body.id);

      // Wave D (Owner Decision C) allows mixed settlement on SP without mutually excluding reimbursement;
      // editing SP V1 placeholder without required paymentLines fails validation (400), and selectable-procurements still excludes active links.
      const editPlaceholderRes = await request(
        `/spot-procurement-payments/${spV1Placeholder.id}/draft`,
        "PATCH",
        {
          paymentType: "company_direct",
          merchantName: "五金行",
          payeeName: "五金行",
          paymentMethods: ["bank_transfer"],
          channels: [{ channelType: "bank_transfer", isPrimary: true, accountName: "五金行", bankName: "建行", accountNumber: "1234" }],
          actualLines: [{ materialName: "螺栓", specification: "M10", unit: "盒", quantity: "1", unitPrice: "100" }]
        },
        users.material_staff.token
      );
      expect([400, 409]).toContain(editPlaceholderRes.status);

      // Decision C (#420): open procurements remain selectable for additional employee reimbursements even after existing reimbursement links
      const selectableAfter = await request(
        `/expense-claims/selectable-procurements?projectId=${project.id}`,
        "GET",
        undefined,
        users.employee.token
      );
      expect(selectableAfter.status).toBe(200);
      const selectableIds = ((selectableAfter.body.items as Array<{ id: string }>) ?? []).map((i) => i.id);
      expect(selectableIds).toContain(gpV2.id);
      expect(selectableIds).toContain(gpV1.id);
      expect(selectableIds).toContain(spV2.id);
      expect(selectableIds).toContain(spV1.id);

      // Submit GP merged claim (by proxy comprehensive_staff) -> verify deputy_general_manager IS included
      const submitGp = await request(`/expense-claims/${gpClaimId}/submission`, "POST", {}, users.comprehensive_staff.token);
      expect(submitGp.status).toBe(201);
      const gpApprovalId = String(submitGp.body.approvalInstanceId);
      const gpInstance = await ownerDb.approvalInstance.findUniqueOrThrow({ where: { id: gpApprovalId } });
      const gpNodes = gpInstance.frozenNodes as Array<{ name: string; roleKeys: string[] }>;
      expect(gpNodes.some((n) => n.roleKeys.includes("deputy_general_manager"))).toBe(true);

      // Serial order (project_manager -> comprehensive_director -> finance_director -> deputy_general_manager -> chairman):
      // First approve project_manager & comprehensive_director so finance_director becomes the active node.
      for (const step of [
        { role: "project_manager", token: users.project_manager.token },
        { role: "comprehensive_director", token: users.comprehensive_director.token }
      ]) {
        const idx = gpNodes.findIndex((n) => n.roleKeys.some((r) => r === step.role));
        const res = await request(
          `/expense-claims/${gpClaimId}/approval`,
          "POST",
          { decision: "approve", approvalInstanceId: gpApprovalId, approvalDutyIndex: idx },
          step.token
        );
        if (res.status !== 201) {
          throw new Error(`${step.role} review failed (${res.status}): ${JSON.stringify(res.body)}`);
        }
      }

      // Dual-hit selfReview: finance_director is the actual applicantUserId (while instance.applicantUserId is comprehensive_staff) -> reviewing without confirmationPassword must fail 400!
      const fdDetail = await request(`/expense-claims/${gpClaimId}`, "GET", undefined, users.finance_director.token);
      expect((fdDetail.body.approval as { requiresSelfReviewConfirmation: boolean }).requiresSelfReviewConfirmation).toBe(true);

      const fdDutyIdx = gpNodes.findIndex((n) => n.roleKeys.includes("finance_director"));
      const selfReviewFail = await request(
        `/expense-claims/${gpClaimId}/approval`,
        "POST",
        { decision: "approve", approvalInstanceId: gpApprovalId, approvalDutyIndex: fdDutyIdx },
        users.finance_director.token
      );
      expect(selfReviewFail.status).toBe(400);

      // Approve remaining GP nodes (with self-review password for finance_director) -> auto-closes GP V2 & GP V1!
      const gpReviewPlan = [
        { role: "finance_director", token: users.finance_director.token, self: true },
        { role: "deputy_general_manager", token: users.deputy_general_manager.token, self: false },
        { role: "chairman", token: users.chairman.token, self: false }
      ];
      for (const step of gpReviewPlan) {
        const idx = gpNodes.findIndex((n) => n.roleKeys.some((r) => r === step.role));
        const res = await request(
          `/expense-claims/${gpClaimId}/approval`,
          "POST",
          {
            decision: "approve",
            approvalInstanceId: gpApprovalId,
            approvalDutyIndex: idx,
            ...(step.self ? { selfReviewReason: "实控审批确认", confirmationPassword: password } : {})
          },
          step.token
        );
        if (res.status !== 201) {
          throw new Error(`${step.role} review failed (${res.status}): ${JSON.stringify(res.body)}`);
        }
      }
      const gpV2Closed = await ownerDb.generalProcurement.findUniqueOrThrow({ where: { id: gpV2.id } });
      const gpV1Closed = await ownerDb.generalProcurement.findUniqueOrThrow({ where: { id: gpV1.id } });
      expect(gpV2Closed.status).toBe("closed");
      expect(gpV2Closed.revision).toBe(gpV2.revision + 1);
      expect(gpV2Closed.closedByUserId).toBe(users.chairman.id);
      expect(gpV1Closed.status).toBe("closed");
      expect(gpV1Closed.revision).toBe(gpV1.revision + 1);
      expect(gpV1Closed.closedByUserId).toBe(users.chairman.id);

      // Submit SP merged claim -> verify deputy_general_manager is NOT included -> approve all -> auto-closes SP V2 & SP V1 AND invalidates SP V1 placeholder!
      const submitSp = await request(`/expense-claims/${spClaimId}/submission`, "POST", {}, users.employee.token);
      expect(submitSp.status).toBe(201);
      const spApprovalId = String(submitSp.body.approvalInstanceId);
      const spInstance = await ownerDb.approvalInstance.findUniqueOrThrow({ where: { id: spApprovalId } });
      const spNodes = spInstance.frozenNodes as Array<{ name: string; roleKeys: string[] }>;
      expect(spNodes.some((n) => n.roleKeys.includes("deputy_general_manager"))).toBe(false);

      // Check comprehensive_staff non-draft SP read-only access + invoice attachment preview check
      const compReadSp = await request(`/spot-procurements/${spV2.id}`, "GET", undefined, users.comprehensive_staff.token);
      expect(compReadSp.status).toBe(200);
      expect(compReadSp.body.isMergedReimbursement).toBe(true);
      expect(compReadSp.body.mergedProcurementCount).toBe(2);

      // Comprehensive_staff cannot mutate or close SP (read-only)
      const compCloseSp = await request(`/spot-procurements/${spV2.id}/close`, "POST", { reason: "越权" }, users.comprehensive_staff.token);
      expect(compCloseSp.status).toBe(403);

      const spReviewPlan = [
        { role: "project_manager", token: users.project_manager.token },
        { role: "comprehensive_director", token: users.comprehensive_director.token },
        { role: "finance_director", token: users.finance_director.token },
        { role: "chairman", token: users.chairman.token }
      ];
      for (const step of spReviewPlan) {
        const idx = spNodes.findIndex((n) => n.roleKeys.some((r) => r === step.role));
        const res = await request(
          `/expense-claims/${spClaimId}/approval`,
          "POST",
          { decision: "approve", approvalInstanceId: spApprovalId, approvalDutyIndex: idx },
          step.token
        );
        if (res.status !== 201) {
          throw new Error(`${step.role} review failed (${res.status}): ${JSON.stringify(res.body)}`);
        }
      }
      expect((await ownerDb.spotProcurement.findUniqueOrThrow({ where: { id: spV2.id } })).status).toBe("closed");
      expect((await ownerDb.spotProcurement.findUniqueOrThrow({ where: { id: spV1.id } })).status).toBe("closed");
      const invalidatedPlaceholder = await ownerDb.spotProcurementPayment.findUniqueOrThrow({
        where: { id: spV1Placeholder.id }
      });
      expect(invalidatedPlaceholder.status).toBe("invalidated");
      expect(invalidatedPlaceholder.invalidatedByUserId).toBe(users.chairman.id);

      // GP ledger checks actualAmountCents is null for merged GP & mergedReimbursement populated
      const gpList = await request(`/general-procurements?projectId=${project.id}`, "GET", undefined, users.comprehensive_staff.token);
      expect(gpList.status).toBe(200);
      const gpItems = gpList.body.items as Array<{ id: string; actualAmountCents: string | null; linkedProcurementCount: number | null }>;
      const gpV2Row = gpItems.find((item) => item.id === gpV2.id);
      expect(gpV2Row?.actualAmountCents).toBeNull();
      expect(gpV2Row?.linkedProcurementCount).toBe(2);

      // GP Excel export anti-double-count verification
      const gpExportRes = await fetch(`${base}/general-procurements/ledger-export?projectId=${project.id}`, {
        headers: { authorization: `Bearer ${users.comprehensive_staff.token}` }
      });
      expect(gpExportRes.status).toBe(200);
      const gpWorkbook = new ExcelJS.Workbook();
      await gpWorkbook.xlsx.load(Buffer.from(await gpExportRes.arrayBuffer()) as unknown as ExcelJS.Buffer);
      const gpSheet = gpWorkbook.getWorksheet("综合采购台账");
      expect(gpSheet).toBeDefined();
      const exportTexts: string[] = [];
      gpSheet!.eachRow((row) => {
        row.eachCell((cell) => {
          if (cell.value != null) exportTexts.push(String(cell.value));
        });
      });
      expect(exportTexts.some((t) => t.includes("合并报销（共2单合计¥250.00"))).toBe(true);
      expect(exportTexts.some((t) => t.includes("不含待确定金额及合并报销整单金额"))).toBe(true);

      // =========================================================================
      // 4. Same-project / company-daily constraints, bidirectional mutex,
      //    occupation & release state machine, active-only proxy, draft SP ACL,
      //    attachment ACL, and dual-hit self-review (actor === instance.applicant)
      // =========================================================================
      const project2 = await ownerDb.project.create({
        data: { code: `EP707-P2-${suffix}`, name: `跨项目隔离-${suffix}`, isActive: true }
      });
      await ownerDb.userPosition.create({
        data: { userId: users.employee.id, positionId: empPos.id, projectId: project2.id }
      });
      const gpProj2 = await ownerDb.generalProcurement.create({
        data: {
          code: `ZHCG-P2-${suffix}`,
          requestKey: randomUUID(),
          creationFingerprint: `fp-${randomUUID()}`,
          projectId: project2.id,
          companyEntityId: company.id,
          companyNameSnapshot: company.name,
          applicantUserId: users.employee.id,
          applicantNameSnapshot: users.employee.name,
          category: "office_supplies",
          reason: "二号项目采购",
          estimatedAmount: "100.0000",
          lines: [
            {
              id: randomUUID(),
              name: "文件夹",
              specification: "标准",
              unit: "个",
              quantity: "10",
              unitPrice: "10",
              estimatedAmount: "100",
              requiredOn: null,
              note: null
            }
          ],
          requestProtocolVersion: 2,
          scope: "project",
          status: "approved_pending_procurement"
        }
      });
      const spProj2 = await ownerDb.spotProcurement.create({
        data: {
          projectId: project2.id,
          code: `LXCG-P2-${suffix}`,
          applicantUserId: users.material_staff.id,
          handlerUserId: users.material_staff.id,
          status: "approved_in_progress"
        }
      });
      const spProj2Ver = await ownerDb.spotProcurementVersion.create({
        data: {
          procurementId: spProj2.id,
          versionNo: 1,
          requestProtocolVersion: 2,
          status: "approved",
          reason: "二号项目零采",
          estimatedTotalAmount: "100.0000",
          handlerUserId: users.material_staff.id,
          applicationDepartmentSnapshot: "工程部",
          applicationNameSnapshot: users.material_staff.name,
          purchaserNameSnapshot: users.material_staff.name,
          purchaserDepartmentNameSnapshot: "物资部",
          createdByUserId: users.material_staff.id,
          submittedAt: new Date("2026-12-10T01:00:00.000Z"),
          approvedAt: new Date("2026-12-10T02:00:00.000Z")
        }
      });
      await ownerDb.spotProcurement.update({ where: { id: spProj2.id }, data: { currentVersionId: spProj2Ver.id } });

      const spDraft = await ownerDb.spotProcurement.create({
        data: {
          projectId: project.id,
          code: `LXCG-DR-${suffix}`,
          applicantUserId: users.material_staff.id,
          handlerUserId: users.material_staff.id,
          status: "draft"
        }
      });
      // comprehensive_staff CANNOT read draft SpotProcurement
      expect((await request(`/spot-procurements/${spDraft.id}`, "GET", undefined, users.comprehensive_staff.token)).status).toBe(403);

      // Seed lifecycle GPs, company-daily GPs, GP direct payment target, and lifecycle SP
      const createSeededGp = (code: string, scope: "project" | "company_daily", projId: string | null) =>
        ownerDb.generalProcurement.create({
          data: {
            code,
            requestKey: randomUUID(),
            creationFingerprint: `fp-${randomUUID()}`,
            projectId: projId,
            companyEntityId: company.id,
            companyNameSnapshot: company.name,
            applicantUserId: users.employee.id,
            applicantNameSnapshot: users.employee.name,
            category: "office_supplies",
            reason: `测试-${code}`,
            estimatedAmount: "120.0000",
            lines: [
              {
                id: randomUUID(),
                name: "测试物料",
                specification: "标准",
                unit: "批",
                quantity: "1",
                unitPrice: "120",
                estimatedAmount: "120",
                requiredOn: null,
                note: null
              }
            ],
            requestProtocolVersion: 2,
            scope,
            status: "approved_pending_procurement"
          }
        });
      const gpLc1 = await createSeededGp(`ZHCG-LC1-${suffix}`, "project", project.id);
      const gpLc2 = await createSeededGp(`ZHCG-LC2-${suffix}`, "project", project.id);
      const gpDaily1 = await createSeededGp(`ZHCG-DL1-${suffix}`, "company_daily", null);
      const gpDaily2 = await createSeededGp(`ZHCG-DL2-${suffix}`, "company_daily", null);
      const gpDirectTarget = await createSeededGp(`ZHCG-DIR-${suffix}`, "project", project.id);

      const spLc = await ownerDb.spotProcurement.create({
        data: {
          projectId: project.id,
          code: `LXCG-LC-${suffix}`,
          applicantUserId: users.material_staff.id,
          handlerUserId: users.material_staff.id,
          status: "approved_in_progress"
        }
      });
      const spLcVer = await ownerDb.spotProcurementVersion.create({
        data: {
          procurementId: spLc.id,
          versionNo: 1,
          requestProtocolVersion: 2,
          status: "approved",
          reason: "生命周期零采",
          estimatedTotalAmount: "100.0000",
          handlerUserId: users.material_staff.id,
          applicationDepartmentSnapshot: "工程部",
          applicationNameSnapshot: users.material_staff.name,
          purchaserNameSnapshot: users.material_staff.name,
          purchaserDepartmentNameSnapshot: "物资部",
          createdByUserId: users.material_staff.id,
          submittedAt: new Date("2026-12-10T01:00:00.000Z"),
          approvedAt: new Date("2026-12-10T02:00:00.000Z")
        }
      });
      await ownerDb.spotProcurement.update({ where: { id: spLc.id }, data: { currentVersionId: spLcVer.id } });
      await ownerDb.spotProcurementLine.create({
        data: {
          versionId: spLcVer.id,
          sortOrder: 1,
          materialName: "水泥",
          specification: "42.5",
          unit: "袋",
          quantity: "2",
          unitPrice: "50",
          amountCents: 10000n
        }
      });

      const baseLine = {
        expenseCategory: "办公用品",
        occurredOn: "2026-12-11",
        purpose: "物料",
        receiptCount: 1,
        amountCents: "10000",
        evidenceType: "invoice"
      };

      // Cross-project GP merge (400), cross-project SP merge (400), company-daily + project GP mix (400)
      expect(
        (
          await request(
            "/expense-claims",
            "POST",
            {
              claimType: "reimbursement",
              generalProcurementIds: [gpLc1.id, gpProj2.id],
              projectId: project.id,
              paymentSubjectKind: "company",
              companyEntityId: company.id,
              reason: "跨项目GP应被拒",
              requestedAmountCents: "10000",
              lines: [baseLine]
            },
            users.employee.token
          )
        ).status
      ).toBe(400);

      expect(
        (
          await request(
            "/expense-claims",
            "POST",
            {
              claimType: "reimbursement",
              spotProcurementIds: [spLc.id, spProj2.id],
              projectId: project.id,
              paymentSubjectKind: "company",
              companyEntityId: company.id,
              reason: "跨项目SP应被拒",
              requestedAmountCents: "10000",
              lines: [baseLine]
            },
            users.employee.token
          )
        ).status
      ).toBe(400);

      expect(
        (
          await request(
            "/expense-claims",
            "POST",
            {
              claimType: "reimbursement",
              generalProcurementIds: [gpDaily1.id, gpLc1.id],
              projectId: project.id,
              paymentSubjectKind: "company",
              companyEntityId: company.id,
              reason: "公司日常与项目混选应被拒",
              requestedAmountCents: "10000",
              lines: [baseLine]
            },
            users.employee.token
          )
        ).status
      ).toBe(400);

      // Inactive employee proxy rejected
      const inactiveEmp = await ownerDb.user.create({
        data: {
          name: `停用员工-${suffix}`,
          phone: `187${suffix.replace(/\D/g, "1").padEnd(8, "2").slice(0, 8)}`,
          passwordHash,
          mustChangePassword: false,
          isActive: false
        }
      });
      expect(
        (
          await request(
            "/expense-claims",
            "POST",
            {
              claimType: "reimbursement",
              generalProcurementIds: [gpLc1.id],
              projectId: project.id,
              paymentSubjectKind: "company",
              companyEntityId: company.id,
              applicantUserId: inactiveEmp.id,
              reason: "代填停用员工应被拒",
              requestedAmountCents: "10000",
              lines: [baseLine]
            },
            users.comprehensive_staff.token
          )
        ).status
      ).toBeGreaterThanOrEqual(400);

      // Proxy role revocation check: temporary comprehensive_staff creates draft, loses role, then submit/delete rejected 403
      const tempCompPhone = `188${String(20000000 + (Number.parseInt(suffix.slice(0, 4), 16) % 900)).slice(0, 8)}`;
      const tempCompUser = await ownerDb.user.create({
        data: { name: `临时综合员-${suffix}`, phone: tempCompPhone, passwordHash, mustChangePassword: false, isActive: true }
      });
      const compStaffPos = await ownerDb.position.findUniqueOrThrow({ where: { key: "comprehensive_staff" } });
      const tempCompPosAssign = await ownerDb.userPosition.create({
        data: { userId: tempCompUser.id, positionId: compStaffPos.id, projectId: null }
      });
      const tempLogin = await request("/auth/login", "POST", { phone: tempCompPhone, password });
      const tempToken = String((tempLogin.body.tokens as { accessToken: string }).accessToken);
      const revDraft = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "reimbursement",
          generalProcurementIds: [gpLc1.id],
          projectId: project.id,
          paymentSubjectKind: "company",
          companyEntityId: company.id,
          applicantUserId: users.employee.id,
          reason: "权限收回前代填草稿",
          requestedAmountCents: "10000",
          lines: [baseLine]
        },
        tempToken
      );
      expect(revDraft.status).toBe(201);
      const revDraftId = String(revDraft.body.id);
      const revDraftDet = await request(`/expense-claims/${revDraftId}`, "GET", undefined, tempToken);
      await ownerDb.userPosition.delete({ where: { id: tempCompPosAssign.id } });
      expect((await request(`/expense-claims/${revDraftId}/submission`, "POST", {}, tempToken)).status).toBe(403);
      expect(
        (
          await request(
            `/expense-claims/${revDraftId}/draft-deletion`,
            "POST",
            { expectedUpdatedAt: revDraftDet.body.updatedAt },
            tempToken
          )
        ).status
      ).toBe(403);
      // Restore role so tempCompUser can delete the draft cleanly, freeing gpLc1
      await ownerDb.userPosition.create({
        data: { userId: tempCompUser.id, positionId: compStaffPos.id, projectId: null }
      });
      expect(
        (
          await request(
            `/expense-claims/${revDraftId}/draft-deletion`,
            "POST",
            { expectedUpdatedAt: revDraftDet.body.updatedAt },
            tempToken
          )
        ).status
      ).toBe(201);

      // Bidirectional mutex + occupation & release state machine for GP (gpLc1 + gpLc2)
      const lcGpDraft = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "reimbursement",
          generalProcurementIds: [gpLc1.id, gpLc2.id],
          projectId: project.id,
          paymentSubjectKind: "company",
          companyEntityId: company.id,
          reason: "生命周期测试合并报销",
          requestedAmountCents: "15000",
          lines: [{ ...baseLine, amountCents: "15000" }]
        },
        users.employee.token
      );
      expect(lcGpDraft.status).toBe(201);
      const lcGpId = String(lcGpDraft.body.id);

      // Decision C (#420): GP -> Direct payment (incidental_expense) succeeds (201) alongside active reimbursement;
      // GP -> ActualPurchaseBatch remains blocked (409).
      expect(
        (
          await request(
            "/expense-claims",
            "POST",
            {
              claimType: "incidental_expense",
              generalProcurementId: gpLc1.id,
              generalProcurementRequestKey: randomUUID(),
              projectId: project.id,
              paymentSubjectKind: "company",
              companyEntityId: company.id,
              incidentalExpenseCategory: "procurement_office_supplies",
              payeeName: "供应商A",
              reason: "混用直付（拍板C）",
              requestedAmountCents: "10000"
            },
            users.comprehensive_staff.token
          )
        ).status
      ).toBe(201);

      expect(
        (
          await request(
            "/actual-purchase-batches",
            "POST",
            {
              kind: "general",
              procurementId: gpLc1.id,
              companyEntityId: company.id,
              supplierName: "供应商A",
              totalAmountCents: "10000",
              idempotencyKey: `apb-gp-${suffix}`,
              lines: [{ materialName: "打印纸", amountCents: "10000" }]
            },
            users.comprehensive_staff.token
          )
        ).status
      ).toBe(409);

      // Decision C (#420): direct payment + multiple employee reimbursements on the same open GP all succeed end-to-end in PG16!
      const directGpRes = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "incidental_expense",
          generalProcurementId: gpDirectTarget.id,
          generalProcurementRequestKey: randomUUID(),
          projectId: project.id,
          paymentSubjectKind: "company",
          companyEntityId: company.id,
          incidentalExpenseCategory: "procurement_office_supplies",
          payeeName: "办公供应商",
          reason: "先有对公直付",
          requestedAmountCents: "10000"
        },
        users.comprehensive_staff.token
      );
      expect(directGpRes.status).toBe(201);

      const mixedReimb1 = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "reimbursement",
          projectId: project.id,
          paymentSubjectKind: "company",
          companyEntityId: company.id,
          generalProcurementIds: [gpDirectTarget.id],
          reason: "直付后追加第一笔员工垫付报销",
          requestedAmountCents: "3000",
          lines: [{ ...baseLine, amountCents: "3000" }]
        },
        users.employee.token
      );
      expect(mixedReimb1.status).toBe(201);

      const mixedReimb2 = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "reimbursement",
          projectId: project.id,
          paymentSubjectKind: "company",
          companyEntityId: company.id,
          generalProcurementIds: [gpDirectTarget.id],
          reason: "直付后追加第二笔员工垫付报销",
          requestedAmountCents: "2000",
          lines: [{ ...baseLine, amountCents: "2000" }]
        },
        users.employee.token
      );
      expect(mixedReimb2.status).toBe(201);

      // Direct payment AFTER active reimbursements also succeeds under Decision C (#420)
      const directAfterReimb = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "incidental_expense",
          generalProcurementId: gpDirectTarget.id,
          generalProcurementRequestKey: randomUUID(),
          projectId: project.id,
          paymentSubjectKind: "company",
          companyEntityId: company.id,
          incidentalExpenseCategory: "procurement_office_supplies",
          payeeName: "办公供应商2",
          reason: "报销后再发起对公直付",
          requestedAmountCents: "4000"
        },
        users.comprehensive_staff.token
      );
      expect(directAfterReimb.status).toBe(201);

      // Submit lcGpId -> Withdraw -> immediately releases procurement occupation (Wave 1 Requirement 4)!
      const subLcGp1 = await request(`/expense-claims/${lcGpId}/submission`, "POST", {}, users.employee.token);
      expect(subLcGp1.status).toBe(201);
      const wdRes = await request(
        `/expense-claims/${lcGpId}/withdrawal`,
        "POST",
        { approvalInstanceId: subLcGp1.body.approvalInstanceId },
        users.employee.token
      );
      expect(wdRes.status).toBe(201);
      expect(
        await ownerDb.expenseClaimProcurementLink.count({
          where: { expenseClaimId: lcGpId, isActive: true }
        })
      ).toBe(0);
      expect(
        (await ownerDb.expenseClaim.findUniqueOrThrow({ where: { id: lcGpId } })).linkedProcurementKind
      ).toBeNull();
      // Both gpLc1 & gpLc2 are immediately selectable again after withdraw
      const selAfterWithdraw = await request(
        `/expense-claims/selectable-procurements?projectId=${project.id}&kind=general`,
        "GET",
        undefined,
        users.employee.token
      );
      const selAfterWithdrawIds = ((selAfterWithdraw.body.items as Array<{ id: string }>) ?? []).map((i) => i.id);
      expect(selAfterWithdrawIds).toEqual(expect.arrayContaining([gpLc1.id, gpLc2.id]));

      // Re-link [gpLc1, gpLc2] in draft, re-submit -> comprehensive_director returns to draft -> keeps occupation!
      const detAfterWithdraw = await request(`/expense-claims/${lcGpId}`, "GET", undefined, users.employee.token);
      const relinkRes = await request(
        `/expense-claims/${lcGpId}/draft`,
        "PATCH",
        {
          expectedUpdatedAt: detAfterWithdraw.body.updatedAt,
          reason: "撤回后重新关联两笔采购单",
          generalProcurementIds: [gpLc1.id, gpLc2.id]
        },
        users.employee.token
      );
      expect(relinkRes.status).toBe(200);
      const subLcGp2 = await request(`/expense-claims/${lcGpId}/submission`, "POST", {}, users.employee.token);
      expect(subLcGp2.status).toBe(201);
      const lcApprovalId2 = String(subLcGp2.body.approvalInstanceId);
      const lcInst2 = await ownerDb.approvalInstance.findUniqueOrThrow({ where: { id: lcApprovalId2 } });
      const lcNodes2 = lcInst2.frozenNodes as Array<{ roleKeys: string[] }>;
      const retRes = await request(
        `/expense-claims/${lcGpId}/approval`,
        "POST",
        {
          decision: "reject",
          comment: "退回补充",
          approvalInstanceId: lcApprovalId2,
          approvalDutyIndex: lcNodes2.findIndex((n) => n.roleKeys.includes("project_manager"))
        },
        users.project_manager.token
      );
      expect(retRes.status).toBe(201);
      expect(retRes.body.status).toBe("draft");
      expect(
        await ownerDb.expenseClaimProcurementLink.count({
          where: { expenseClaimId: lcGpId, isActive: true }
        })
      ).toBe(2);

      // Draft remove gpLc2 via PATCH /draft -> soft-releases gpLc2!
      const detAfterRet = await request(`/expense-claims/${lcGpId}`, "GET", undefined, users.employee.token);
      const editRes = await request(
        `/expense-claims/${lcGpId}/draft`,
        "PATCH",
        {
          expectedUpdatedAt: detAfterRet.body.updatedAt,
          reason: "移除二号采购单",
          generalProcurementIds: [gpLc1.id]
        },
        users.employee.token
      );
      expect(editRes.status).toBe(200);
      const releasedGp2 = await ownerDb.expenseClaimProcurementLink.findFirstOrThrow({
        where: { expenseClaimId: lcGpId, generalProcurementId: gpLc2.id },
        orderBy: [{ createdAt: "desc" }]
      });
      expect(releasedGp2.isActive).toBe(false);
      expect(releasedGp2.releasedAt).not.toBeNull();
      expect(releasedGp2.releaseReason).toBe("draft_removed");

      // Decision C (#420): both open gpLc2 and gpLc1 remain selectable
      const selAfterRemove = await request(
        `/expense-claims/selectable-procurements?projectId=${project.id}&kind=general`,
        "GET",
        undefined,
        users.employee.token
      );
      const selAfterRemoveIds = ((selAfterRemove.body.items as Array<{ id: string }>) ?? []).map((i) => i.id);
      expect(selAfterRemoveIds).toContain(gpLc2.id);
      expect(selAfterRemoveIds).toContain(gpLc1.id);

      // Abandon returned claim -> releases gpLc1!
      const detAfterEdit = await request(`/expense-claims/${lcGpId}`, "GET", undefined, users.employee.token);
      const abandonRes = await request(
        `/expense-claims/${lcGpId}/abandonment`,
        "POST",
        { expectedUpdatedAt: detAfterEdit.body.updatedAt, reason: "放弃测试" },
        users.employee.token
      );
      expect(abandonRes.status).toBe(201);
      const releasedGp1 = await ownerDb.expenseClaimProcurementLink.findFirstOrThrow({
        where: { expenseClaimId: lcGpId, generalProcurementId: gpLc1.id },
        orderBy: [{ createdAt: "desc" }]
      });
      expect(releasedGp1.isActive).toBe(false);
      expect(releasedGp1.releaseReason).toBe("claim_voided");

      // DB guard blocks physical DELETE on ExpenseClaimProcurementLink even by owner without GUC
      await expect(
        ownerDb.$executeRawUnsafe(`DELETE FROM public."ExpenseClaimProcurementLink" WHERE "id" = '${releasedGp1.id}'`)
      ).rejects.toThrow(/不能直接物理删除采购关联记录|23514/);

      // SP bidirectional mutex (createDirectPayment / recreateDraft / ActualPurchaseBatch) + attachment ACL
      const spLcDraft = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "reimbursement",
          spotProcurementIds: [spLc.id],
          projectId: project.id,
          paymentSubjectKind: "company",
          companyEntityId: company.id,
          reason: "SP互斥与附件权限测试",
          requestedAmountCents: "10000",
          lines: [baseLine]
        },
        users.employee.token
      );
      expect(spLcDraft.status).toBe(201);
      const spLcClaimId = String(spLcDraft.body.id);

      // Attach invoice on draft -> material_staff (procurement viewer) CANNOT download while claim is still draft
      const invFd = new FormData();
      invFd.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "invoice.png");
      const upInv = await request(`/expense-claims/${spLcClaimId}/draft-attachment-file-uploads`, "POST", invFd, users.employee.token);
      expect(upInv.status).toBe(201);
      const invFileId = String(upInv.body.id);
      const attInv = await request(
        `/expense-claims/${spLcClaimId}/attachments`,
        "POST",
        { fileId: invFileId, category: "invoice", expenseCategory: "办公用品" },
        users.employee.token
      );
      expect(attInv.status).toBe(201);
      expect((await request(`/files/${invFileId}/download-ticket`, "POST", {}, users.material_staff.token)).status).toBe(403);

      // ActualPurchaseBatch still blocked 409 while linked (Wave D allows direct payment mixed settlement)
      expect(
        (
          await request(
            "/actual-purchase-batches",
            "POST",
            {
              kind: "spot_material",
              procurementId: spLc.id,
              supplierName: "建材商",
              totalAmountCents: "10000",
              idempotencyKey: `apb-sp-${suffix}`,
              lines: [{ materialName: "水泥", amountCents: "10000" }]
            },
            users.material_staff.token
          )
        ).status
      ).toBe(409);

      // Submit spLcClaimId -> non-draft claim invoice IS readable by SP procurement viewer (material_staff), denied to unrelated user
      expect((await request(`/expense-claims/${spLcClaimId}/submission`, "POST", {}, users.employee.token)).status).toBe(201);
      expect([200, 201]).toContain(
        (await request(`/files/${invFileId}/download-ticket`, "POST", {}, users.material_staff.token)).status
      );

      // Company-daily merged GP reimbursement (gpDaily1 + gpDaily2, projectId: null) + comprehensive_director proxy self-review!
      const dailyMerged = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "reimbursement",
          generalProcurementIds: [gpDaily1.id, gpDaily2.id],
          closeProcurementOnApprove: true,
          paymentSubjectKind: "company",
          companyEntityId: company.id,
          applicantUserId: users.employee.id,
          reason: "公司日常合并报销",
          requestedAmountCents: "18000",
          lines: [{ ...baseLine, amountCents: "18000" }]
        },
        users.comprehensive_director.token
      );
      expect(dailyMerged.status).toBe(201);
      const dailyId = String(dailyMerged.body.id);
      const subDaily = await request(`/expense-claims/${dailyId}/submission`, "POST", {}, users.comprehensive_director.token);
      expect(subDaily.status).toBe(201);
      const dailyAppId = String(subDaily.body.approvalInstanceId);
      const dailyInst = await ownerDb.approvalInstance.findUniqueOrThrow({ where: { id: dailyAppId } });
      const dailyNodes = dailyInst.frozenNodes as Array<{ roleKeys: string[] }>;

      // comprehensive_director submitted this proxy claim (instance.applicantUserId === comprehensive_director.id) -> self-review on node 0!
      const cdDetail = await request(`/expense-claims/${dailyId}`, "GET", undefined, users.comprehensive_director.token);
      expect((cdDetail.body.approval as { requiresSelfReviewConfirmation: boolean }).requiresSelfReviewConfirmation).toBe(true);
      const cdIdx = dailyNodes.findIndex((n) => n.roleKeys.includes("comprehensive_director"));
      expect(
        (
          await request(
            `/expense-claims/${dailyId}/approval`,
            "POST",
            { decision: "approve", approvalInstanceId: dailyAppId, approvalDutyIndex: cdIdx },
            users.comprehensive_director.token
          )
        ).status
      ).toBe(400);

      for (const step of [
        { role: "comprehensive_director", token: users.comprehensive_director.token, self: true },
        { role: "finance_director", token: users.finance_director.token, self: false },
        { role: "deputy_general_manager", token: users.deputy_general_manager.token, self: false },
        { role: "chairman", token: users.chairman.token, self: false }
      ]) {
        const idx = dailyNodes.findIndex((n) => n.roleKeys.includes(step.role));
        if (idx < 0) continue;
        const r = await request(
          `/expense-claims/${dailyId}/approval`,
          "POST",
          {
            decision: "approve",
            approvalInstanceId: dailyAppId,
            approvalDutyIndex: idx,
            ...(step.self ? { selfReviewReason: "代填人复核", confirmationPassword: password } : {})
          },
          step.token
        );
        expect(r.status).toBe(201);
      }
      expect((await ownerDb.generalProcurement.findUniqueOrThrow({ where: { id: gpDaily1.id } })).status).toBe("closed");
      expect((await ownerDb.generalProcurement.findUniqueOrThrow({ where: { id: gpDaily2.id } })).status).toBe("closed");

      // =========================================================================
      // Regression 1: editReturnedDraft transitions (null -> general -> spot_material)
      // & clears costBearingCompanyEntityId while rejecting explicit non-null company
      // =========================================================================
      const companyVer = await ownerDb.companyEntityVersion.create({
        data: {
          companyEntityId: company.id,
          versionNo: 1,
          name: company.name,
          unifiedSocialCreditCode: company.unifiedSocialCreditCode,
          isActive: true,
          action: "create",
          actorUserId: users.chairman.id
        }
      });
      await ownerDb.projectParticipatingCompany.create({
        data: {
          projectId: project.id,
          companyEntityId: company.id,
          companyEntityVersionId: companyVer.id,
          companyNameSnapshot: company.name,
          companyCreditCodeSnapshot: company.unifiedSocialCreditCode,
          effectiveFrom: new Date("2026-01-01"),
          changeReason: "#708 测试参与公司",
          addedByUserId: users.chairman.id
        }
      });
      const gpEdit = await ownerDb.generalProcurement.create({
        data: {
          code: `ZHCG-EDIT-${suffix}`,
          requestKey: randomUUID(),
          creationFingerprint: `fp-${randomUUID()}`,
          projectId: project.id,
          companyEntityId: company.id,
          companyNameSnapshot: company.name,
          applicantUserId: users.employee.id,
          applicantNameSnapshot: users.employee.name,
          category: "office_supplies",
          reason: "草稿改绑综合采购",
          estimatedAmount: "150.0000",
          lines: gpV2.lines as object[],
          requestProtocolVersion: 2,
          scope: "project",
          status: "approved_pending_procurement"
        }
      });
      const spEdit = await ownerDb.spotProcurement.create({
        data: {
          projectId: project.id,
          code: `LXCG-EDIT-${suffix}`,
          applicantUserId: users.material_staff.id,
          handlerUserId: users.material_staff.id,
          status: "approved_in_progress"
        }
      });
      const spEditVer = await ownerDb.spotProcurementVersion.create({
        data: {
          procurementId: spEdit.id,
          versionNo: 1,
          status: "approved",
          requestProtocolVersion: 1,
          reason: "草稿改绑零星采购",
          handlerUserId: users.material_staff.id,
          applicationDepartmentSnapshot: "工程部",
          applicationNameSnapshot: users.material_staff.name,
          purchaserNameSnapshot: users.material_staff.name,
          purchaserDepartmentNameSnapshot: "工程部",
          createdByUserId: users.material_staff.id
        }
      });
      await ownerDb.spotProcurement.update({ where: { id: spEdit.id }, data: { currentVersionId: spEditVer.id } });
      await ownerDb.spotProcurementLine.create({
        data: {
          versionId: spEditVer.id,
          sortOrder: 1,
          materialName: "膨胀螺栓",
          specification: "M10",
          unit: "盒",
          quantity: "10",
          unitPrice: "10",
          amountCents: 10000n
        }
      });

      const standaloneDraft = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "reimbursement",
          projectId: project.id,
          paymentSubjectKind: "company",
          companyEntityId: company.id,
          costBearingCompanyEntityId: company.id,
          applicantUserId: users.employee.id,
          reason: "独立费用转采购关联",
          requestedAmountCents: "10000",
          lines: [baseLine]
        },
        users.employee.token
      );
      if (standaloneDraft.status !== 201) {
        throw new Error(`standaloneDraft failed (${standaloneDraft.status}): ${JSON.stringify(standaloneDraft.body)}`);
      }
      expect(standaloneDraft.status).toBe(201);
      const editClaimId = String(standaloneDraft.body.id);
      let editUpdatedAt = String((await ownerDb.expenseClaim.findUniqueOrThrow({ where: { id: editClaimId } })).updatedAt.toISOString());
      expect((await ownerDb.expenseClaim.findUniqueOrThrow({ where: { id: editClaimId } })).costBearingCompanyEntityId).toBe(company.id);

      // Explicitly passing non-null costBearingCompanyEntityId alongside procurement links -> 400
      const rejectNonNullBearing = await request(
        `/expense-claims/${editClaimId}/draft`,
        "PATCH",
        {
          expectedUpdatedAt: editUpdatedAt,
          reason: "禁止保留成本承担公司",
          generalProcurementIds: [gpEdit.id],
          costBearingCompanyEntityId: company.id
        },
        users.employee.token
      );
      expect(rejectNonNullBearing.status).toBe(400);

      // null -> general (must clear costBearingCompanyEntityId & update linkedProcurementKind BEFORE inserting links)
      const switchToGp = await request(
        `/expense-claims/${editClaimId}/draft`,
        "PATCH",
        {
          expectedUpdatedAt: editUpdatedAt,
          reason: "切换为综合采购报销",
          generalProcurementIds: [gpEdit.id]
        },
        users.employee.token
      );
      expect(switchToGp.status).toBe(200);
      const afterGpSwitch = await ownerDb.expenseClaim.findUniqueOrThrow({ where: { id: editClaimId } });
      expect(afterGpSwitch.linkedProcurementKind).toBe("general");
      expect(afterGpSwitch.costBearingCompanyEntityId).toBeNull();
      editUpdatedAt = afterGpSwitch.updatedAt.toISOString();
      const gpEditLinks = await ownerDb.expenseClaimProcurementLink.findMany({ where: { expenseClaimId: editClaimId } });
      expect(gpEditLinks).toHaveLength(1);
      expect(gpEditLinks[0]?.isActive).toBe(true);
      expect(gpEditLinks[0]?.generalProcurementId).toBe(gpEdit.id);

      // Direct cross-kind switch (general -> spot_material) is allowed in Wave 1 Requirement 5
      // (3-phase: release old general link -> update linkedProcurementKind -> insert new spot_material link)
      const switchToSp = await request(
        `/expense-claims/${editClaimId}/draft`,
        "PATCH",
        {
          expectedUpdatedAt: editUpdatedAt,
          reason: "直接跨类型切换为零星材料报销",
          spotProcurementIds: [spEdit.id],
          closeProcurementOnApprove: true
        },
        users.employee.token
      );
      expect(switchToSp.status).toBe(200);
      const afterSpSwitch = await ownerDb.expenseClaim.findUniqueOrThrow({ where: { id: editClaimId } });
      expect(afterSpSwitch.linkedProcurementKind).toBe("spot_material");
      expect(afterSpSwitch.costBearingCompanyEntityId).toBeNull();
      const allEditLinks = await ownerDb.expenseClaimProcurementLink.findMany({
        where: { expenseClaimId: editClaimId },
        orderBy: [{ createdAt: "asc" }]
      });
      expect(allEditLinks.find((l) => l.generalProcurementId === gpEdit.id)?.isActive).toBe(false);
      expect(allEditLinks.find((l) => l.generalProcurementId === gpEdit.id)?.releaseReason).toBe("draft_removed");
      expect(allEditLinks.find((l) => l.spotProcurementId === spEdit.id)?.isActive).toBe(true);

      // Submit editClaimId -> approval_pending SP link blocks Spot createVersion & voidProcurement (409)
      const subEdit = await request(`/expense-claims/${editClaimId}/submission`, "POST", {}, users.employee.token);
      expect(subEdit.status).toBe(201);
      const createVerBlocked = await request(
        `/spot-procurements/${spEdit.id}/versions`,
        "POST",
        {
          changeReason: "审批中报销应拦截",
          lines: [
            {
              materialName: "膨胀螺栓",
              unit: "盒",
              quantity: "10",
              estimatedUnitPrice: "10",
              estimatedAmount: "100"
            }
          ]
        },
        users.material_staff.token
      );
      if (createVerBlocked.status !== 409) {
        throw new Error(`createVerBlocked failed (${createVerBlocked.status}): ${JSON.stringify(createVerBlocked.body)}`);
      }
      expect(createVerBlocked.status).toBe(409);
      const voidBlocked = await request(
        `/spot-procurements/${spEdit.id}/voiding`,
        "POST",
        { reason: "审批中报销应拦截撤销" },
        users.project_manager.token
      );
      expect(voidBlocked.status).toBe(409);

      // =========================================================================
      // Regression 2: Concurrent review() auto-close vs manual GP/SP close race
      // (Level 0 Project FOR UPDATE -> Level 1 GP/SP FOR UPDATE -> Level 2 Claim)
      // =========================================================================
      const gpRace = await ownerDb.generalProcurement.create({
        data: {
          code: `ZHCG-RACE-${suffix}`,
          requestKey: randomUUID(),
          creationFingerprint: `fp-${randomUUID()}`,
          projectId: project.id,
          companyEntityId: company.id,
          companyNameSnapshot: company.name,
          applicantUserId: users.employee.id,
          applicantNameSnapshot: users.employee.name,
          category: "office_supplies",
          reason: "并发办结竞态 GP",
          estimatedAmount: "100.0000",
          lines: gpV2.lines as object[],
          requestProtocolVersion: 2,
          scope: "project",
          status: "approved_pending_procurement"
        }
      });
      const gpRaceDraft = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "reimbursement",
          generalProcurementIds: [gpRace.id],
          closeProcurementOnApprove: true,
          projectId: project.id,
          paymentSubjectKind: "company",
          companyEntityId: company.id,
          applicantUserId: users.employee.id,
          reason: "并发办结 GP 报销",
          requestedAmountCents: "10000",
          lines: [baseLine]
        },
        users.employee.token
      );
      expect(gpRaceDraft.status).toBe(201);
      const gpRaceClaimId = String(gpRaceDraft.body.id);
      const gpRaceSub = await request(`/expense-claims/${gpRaceClaimId}/submission`, "POST", {}, users.employee.token);
      expect(gpRaceSub.status).toBe(201);
      const gpRaceAppId = String(gpRaceSub.body.approvalInstanceId);
      const gpRaceNodes = (await ownerDb.approvalInstance.findUniqueOrThrow({ where: { id: gpRaceAppId } })).frozenNodes as Array<{ roleKeys: string[] }>;
      for (const step of [
        { role: "project_manager", token: users.project_manager.token },
        { role: "comprehensive_director", token: users.comprehensive_director.token },
        { role: "finance_director", token: users.finance_director.token },
        { role: "deputy_general_manager", token: users.deputy_general_manager.token }
      ]) {
        const idx = gpRaceNodes.findIndex((n) => n.roleKeys.includes(step.role));
        if (idx >= 0) {
          expect((await request(`/expense-claims/${gpRaceClaimId}/approval`, "POST", { decision: "approve", approvalInstanceId: gpRaceAppId, approvalDutyIndex: idx }, step.token)).status).toBe(201);
        }
      }
      const gpRaceChairIdx = gpRaceNodes.findIndex((n) => n.roleKeys.includes("chairman"));
      const [gpAutoCloseRes, gpManualCloseRes] = await Promise.all([
        request(
          `/expense-claims/${gpRaceClaimId}/approval`,
          "POST",
          { decision: "approve", approvalInstanceId: gpRaceAppId, approvalDutyIndex: gpRaceChairIdx },
          users.chairman.token
        ),
        request(`/general-procurements/${gpRace.id}/close`, "POST", { revision: gpRace.revision, reason: "并发手工办结" }, users.comprehensive_director.token)
      ]);
      expect(gpAutoCloseRes.status).toBe(201);
      expect([200, 201, 409]).toContain(gpManualCloseRes.status);
      expect((await ownerDb.generalProcurement.findUniqueOrThrow({ where: { id: gpRace.id } })).status).toBe("closed");

      // Concurrent SP review() auto-close vs manual SP close
      const spRaceNodes = (await ownerDb.approvalInstance.findUniqueOrThrow({ where: { id: String(subEdit.body.approvalInstanceId) } })).frozenNodes as Array<{ roleKeys: string[] }>;
      const spRaceAppId = String(subEdit.body.approvalInstanceId);
      for (const step of [
        { role: "project_manager", token: users.project_manager.token },
        { role: "comprehensive_director", token: users.comprehensive_director.token },
        { role: "finance_director", token: users.finance_director.token }
      ]) {
        const idx = spRaceNodes.findIndex((n) => n.roleKeys.includes(step.role));
        if (idx >= 0) {
          expect((await request(`/expense-claims/${editClaimId}/approval`, "POST", { decision: "approve", approvalInstanceId: spRaceAppId, approvalDutyIndex: idx }, step.token)).status).toBe(201);
        }
      }
      const spRaceChairIdx = spRaceNodes.findIndex((n) => n.roleKeys.includes("chairman"));
      const [spAutoCloseRes, spManualCloseRes] = await Promise.all([
        request(
          `/expense-claims/${editClaimId}/approval`,
          "POST",
          { decision: "approve", approvalInstanceId: spRaceAppId, approvalDutyIndex: spRaceChairIdx },
          users.chairman.token
        ),
        request(`/spot-procurements/${spEdit.id}/close`, "POST", { reason: "并发手工办结 SP" }, users.material_director.token)
      ]);
      expect(spAutoCloseRes.status).toBe(201);
      expect([200, 201, 409]).toContain(spManualCloseRes.status);
      expect((await ownerDb.spotProcurement.findUniqueOrThrow({ where: { id: spEdit.id } })).status).toBe("closed");

      // =========================================================================
      // Regression 3: #388 backfill / Step A column-filtered ExpenseClaim_lock_standalone_assignment
      // when ProjectAffiliateAssignment already ended
      // =========================================================================
      const endedProj = await ownerDb.project.create({
        data: { code: `EP707-END-${suffix}`, name: `已终止施工企业项目-${suffix}`, isActive: true }
      });
      const endedAssign = await ownerDb.projectAffiliateAssignment.create({
        data: {
          projectId: endedProj.id,
          businessPartyId: affiliate.id,
          businessPartyVersionId: affiliateVersion.id,
          affiliateNameSnapshot: affiliate.name,
          affiliateCreditCodeSnapshot: affiliate.unifiedSocialCreditCode,
          effectiveFrom: new Date("2025-01-01"),
          changeReason: "历史施工企业配置",
          assignedByUserId: users.chairman.id
        }
      });
      const histClaim = await ownerDb.expenseClaim.create({
        data: {
          code: `BX-HIST-${suffix}`,
          claimType: "reimbursement",
          projectId: endedProj.id,
          companyEntityId: company.id,
          companyEntityNameSnapshot: company.name,
          paymentSubject: "company",
          paymentSubjectCompanyEntityId: company.id,
          paymentSubjectNameSnapshot: company.name,
          applicantUserId: users.employee.id,
          applicantNameSnapshot: users.employee.name,
          handledByUserId: users.employee.id,
          handledByNameSnapshot: users.employee.name,
          reason: "历史已审批报销",
          requestedAmountCents: 10000n,
          loanOffsetAmountCents: 0n,
          companyPayableAmountCents: 10000n,
          status: "approved_pending_payment",
          submittedAt: new Date("2025-03-01"),
          approvedAt: new Date("2025-03-02")
        }
      });
      // Simulate historical ended affiliate assignment after histClaim was already approved
      await ownerDb.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.projectAffiliateAssignment.update({
          where: { id: endedAssign.id },
          data: {
            endedAt: new Date("2025-06-30"),
            endedByUserId: users.chairman.id
          }
        });
      });
      // Non-trigger column updates (such as #388 backfill updating linkedProcurementKind) MUST succeed even after assignment ended
      await ownerDb.expenseClaim.update({
        where: { id: histClaim.id },
        data: { linkedProcurementKind: "general" }
      });
      expect((await ownerDb.expenseClaim.findUniqueOrThrow({ where: { id: histClaim.id } })).linkedProcurementKind).toBe("general");
      // Updating trigger-filtered column (e.g. status -> voided) on an ended-assignment project MUST still invoke ExpenseClaim_lock_standalone_assignment
      const [trigMeta] = await ownerDb.$queryRaw<Array<{ def: string }>>`
        SELECT pg_get_triggerdef(t.oid) AS def
        FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        WHERE c.relname = 'ExpenseClaim'
          AND t.tgname = 'ExpenseClaim_lock_standalone_assignment'
          AND NOT t.tgisinternal
      `;
      expect(trigMeta?.def).toContain('UPDATE OF "projectId", "claimType", "actualPurchaseBatchId", status, "voidedAt", "approvedAt"');
    } finally {
      await app.close();
      await ownerDb.$disconnect();
    }
  },
  120000
);
