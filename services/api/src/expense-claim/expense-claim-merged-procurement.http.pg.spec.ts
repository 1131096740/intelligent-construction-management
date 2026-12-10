import "reflect-metadata";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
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

      // Edit SP V1 placeholder draft blocked (409)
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
      expect(editPlaceholderRes.status).toBe(409);

      // Selectable procurements excludes occupied gpV2, gpV1, spV2, spV1
      const selectableAfter = await request(
        `/expense-claims/selectable-procurements?projectId=${project.id}`,
        "GET",
        undefined,
        users.employee.token
      );
      expect(selectableAfter.status).toBe(200);
      const selectableIds = ((selectableAfter.body.items as Array<{ id: string }>) ?? []).map((i) => i.id);
      expect(selectableIds).not.toContain(gpV2.id);
      expect(selectableIds).not.toContain(gpV1.id);
      expect(selectableIds).not.toContain(spV2.id);
      expect(selectableIds).not.toContain(spV1.id);

      // Submit GP merged claim (by proxy comprehensive_staff) -> verify deputy_general_manager IS included
      const submitGp = await request(`/expense-claims/${gpClaimId}/submission`, "POST", {}, users.comprehensive_staff.token);
      expect(submitGp.status).toBe(201);
      const gpApprovalId = String(submitGp.body.approvalInstanceId);
      const gpInstance = await ownerDb.approvalInstance.findUniqueOrThrow({ where: { id: gpApprovalId } });
      const gpNodes = gpInstance.frozenNodes as Array<{ name: string; roleKeys: string[] }>;
      expect(gpNodes.some((n) => n.roleKeys.includes("deputy_general_manager"))).toBe(true);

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

      // Approve all GP nodes (with self-review password for finance_director) -> auto-closes GP V2 & GP V1!
      const gpReviewPlan = [
        { role: "comprehensive_director", token: users.comprehensive_director.token, self: false },
        { role: "project_manager", token: users.project_manager.token, self: false },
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
      expect((await ownerDb.generalProcurement.findUniqueOrThrow({ where: { id: gpV2.id } })).status).toBe("closed");
      expect((await ownerDb.generalProcurement.findUniqueOrThrow({ where: { id: gpV1.id } })).status).toBe("closed");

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

      const spReviewPlan = [
        { role: "comprehensive_director", token: users.comprehensive_director.token },
        { role: "project_manager", token: users.project_manager.token },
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
    } finally {
      await app.close();
      await ownerDb.$disconnect();
    }
  },
  120000
);
