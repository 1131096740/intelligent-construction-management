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

const acceptance = process.env.WAVE1_PG16_RUN === "1" ? test : test.skip;

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=",
  "base64"
);

acceptance(
  "Wave 1 real PG16 HTTP/SQL verification: serial withdraw, pre-first-approval guard + return_to_previous, proxy dual withdraw, link release, full-field draft edit, concurrency races, and payment serial withdraw",
  async () => {
    const runtimeUrl = new URL(process.env.DATABASE_URL ?? "");
    const ownerUrl = new URL(process.env.WAVE1_OWNER_DATABASE_URL ?? "");
    if (
      process.env.NODE_ENV !== "test" ||
      runtimeUrl.hostname !== "127.0.0.1" ||
      ownerUrl.hostname !== "127.0.0.1" ||
      !runtimeUrl.port ||
      process.env.FILE_STORAGE_DRIVER !== "local" ||
      !process.env.FILE_STORAGE_ROOT
    ) {
      throw new Error("WAVE1_PG16_REQUIRES_ISOLATED_PG16");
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

      // 0. Prove NestJS runs strictly as restricted non-superuser jiangkong_runtime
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

      const projectA = await ownerDb.project.create({
        data: { code: `W1A-${suffix}`, name: `Wave1项目A-${suffix}`, isActive: true }
      });
      const projectB = await ownerDb.project.create({
        data: { code: `W1B-${suffix}`, name: `Wave1项目B-${suffix}`, isActive: true }
      });
      const projectUnauth = await ownerDb.project.create({
        data: { code: `W1U-${suffix}`, name: `Wave1无权项目-${suffix}`, isActive: true }
      });
      const company = await ownerDb.companyEntity.create({
        data: {
          name: `Wave1测试公司-${suffix}`,
          unifiedSocialCreditCode: `91530100W${suffix.toUpperCase()}01`,
          dataStatus: "complete",
          isActive: true
        }
      });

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

      const roleSpecs = [
        { key: "employee", name: "普通员工", projectIds: [projectA.id, projectB.id] },
        { key: "employee_other", roleKey: "employee", name: "另一员工", projectIds: [projectA.id] },
        { key: "comprehensive_staff", name: "综合员", projectIds: [null] },
        { key: "comprehensive_director", name: "综合部主管", projectIds: [null] },
        { key: "project_manager", name: "项目经理", projectIds: [projectA.id, projectB.id] },
        { key: "project_manager_a_only", roleKey: "project_manager", name: "项目A专属经理", projectIds: [projectA.id] },
        { key: "contract_staff", name: "合约员", projectIds: [projectA.id] },
        { key: "contract_director", name: "合约主管", projectIds: [null] },
        { key: "finance_director", name: "财务主管", projectIds: [null] },
        { key: "deputy_general_manager", name: "副总经理", projectIds: [null] },
        { key: "chairman", name: "董事长", projectIds: [null] },
        { key: "material_staff", name: "物资员", projectIds: [projectA.id] },
        { key: "material_director", name: "物资主管", projectIds: [null] }
      ];

      const users: Record<string, { id: string; phone: string; name: string; token: string }> = {};
      for (const [index, spec] of roleSpecs.entries()) {
        const phone = `187${String(10000000 + index * 131 + (Number.parseInt(suffix.slice(0, 4), 16) % 80)).slice(0, 8)}`;
        const user = await ownerDb.user.create({
          data: { name: `测${spec.name}`, phone, passwordHash, mustChangePassword: false, isActive: true }
        });
        const posKey = spec.roleKey ?? spec.key;
        const pos = await ownerDb.position.upsert({
          where: { key: posKey },
          update: {},
          create: { key: posKey, name: spec.name }
        });
        for (const pid of spec.projectIds) {
          await ownerDb.userPosition.create({
            data: { userId: user.id, positionId: pos.id, projectId: pid }
          });
          if (pid) {
            await ownerDb.projectMember.create({
              data: { projectId: pid, userId: user.id, positionKey: posKey }
            });
          }
        }
        const login = await request("/auth/login", "POST", { phone, password });
        expect(login.status).toBe(201);
        const token = (login.body.tokens as { accessToken: string }).accessToken;
        users[spec.key] = { id: user.id, phone, name: user.name, token };
        if (
          [
            "comprehensive_director",
            "project_manager",
            "contract_director",
            "finance_director",
            "deputy_general_manager",
            "chairman",
            "material_director"
          ].includes(posKey)
        ) {
          const sig = new FormData();
          sig.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "sig.png");
          expect((await request("/me/signature/canvas", "POST", sig, token)).status).toBe(201);
        }
      }

      // Seed active construction enterprise assignment for projectA & projectB
      const affiliate = await ownerDb.businessParty.create({
        data: {
          name: `施工企业-${suffix}`,
          normalizedName: `w1-aff-${suffix}`,
          unifiedSocialCreditCode: `91530100A${suffix.toUpperCase()}09`,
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
      for (const pid of [projectA.id, projectB.id]) {
        await ownerDb.projectAffiliateAssignment.create({
          data: {
            projectId: pid,
            businessPartyId: affiliate.id,
            businessPartyVersionId: affiliateVersion.id,
            affiliateNameSnapshot: affiliate.name,
            affiliateCreditCodeSnapshot: affiliate.unifiedSocialCreditCode,
            effectiveFrom: new Date("2026-01-01"),
            changeReason: "Wave 1 真库项目配置",
            assignedByUserId: users.chairman.id
          }
        });
      }

      // Seed 2 approved general procurements + 1 approved spot procurement on projectA
      const seedGp = async (label: string) =>
        ownerDb.generalProcurement.create({
          data: {
            code: `ZHCG-${label}-${suffix}`,
            requestKey: randomUUID(),
            creationFingerprint: `fp-${randomUUID()}`,
            projectId: projectA.id,
            companyEntityId: company.id,
            companyNameSnapshot: company.name,
            applicantUserId: users.employee.id,
            applicantNameSnapshot: users.employee.name,
            category: "office_supplies",
            reason: `Wave1通用采购-${label}`,
            estimatedAmount: "200.0000",
            lines: [
              {
                id: randomUUID(),
                name: "打印纸",
                specification: "A4",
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
      const gp1 = await seedGp("G1");
      const gp2 = await seedGp("G2");

      const sp1 = await ownerDb.spotProcurement.create({
        data: {
          projectId: projectA.id,
          code: `LXCG-S1-${suffix}`,
          applicantUserId: users.material_staff.id,
          handlerUserId: users.material_staff.id,
          status: "approved_in_progress"
        }
      });
      const sp1Ver = await ownerDb.spotProcurementVersion.create({
        data: {
          procurementId: sp1.id,
          versionNo: 1,
          requestProtocolVersion: 2,
          status: "approved",
          reason: "Wave1 零星螺栓采购",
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
        where: { id: sp1.id },
        data: { currentVersionId: sp1Ver.id }
      });

      // =========================================================================
      // 1. Serial expense claim withdraw releases procurement links immediately
      //    & freed procurements are immediately usable by another claim!
      // =========================================================================
      const createClaimRes = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "reimbursement",
          projectId: projectA.id,
          paymentSubjectKind: "company",
          companyEntityId: company.id,
          generalProcurementIds: [gp1.id, gp2.id],
          closeProcurementOnApprove: true,
          allowGeneralLoanOffset: true,
          reason: "Wave1合并报销测试",
          requestedAmountYuan: "300.00",
          lines: [
            {
              expenseCategory: "办公用品",
              occurredOn: "2026-12-20",
              purpose: "打印纸耗材",
              receiptCount: 2,
              amountYuan: "300.00",
              evidenceType: "invoice"
            }
          ]
        },
        users.employee.token
      );
      expect(createClaimRes.status).toBe(201);
      const claimId = String(createClaimRes.body.id);
      const originalCode = String(createClaimRes.body.code);
      expect(originalCode).toMatch(/^BX-/);

      // Pure unsubmitted draft supports full edit + detail echoes new boolean options
      const draftDetailBeforeSubmit = await request(`/expense-claims/${claimId}`, "GET", undefined, users.employee.token);
      expect(draftDetailBeforeSubmit.status).toBe(200);
      expect(draftDetailBeforeSubmit.body.canEditReturnedDraft).toBe(true);
      expect(draftDetailBeforeSubmit.body.allowGeneralLoanOffset).toBe(true);
      expect(draftDetailBeforeSubmit.body.closeProcurementOnApprove).toBe(true);

      // Submit -> enters serialV1
      const submit1 = await request(`/expense-claims/${claimId}/submission`, "POST", {}, users.employee.token);
      expect(submit1.status).toBe(201);
      const round1Id = String(submit1.body.approvalInstanceId);

      // Detail under serialV1 MUST expose canWithdrawApproval=true and approval.approvalInstanceId
      const pendingDetail1 = await request(`/expense-claims/${claimId}`, "GET", undefined, users.employee.token);
      expect(pendingDetail1.status).toBe(200);
      expect(pendingDetail1.body.canWithdrawApproval).toBe(true);
      expect((pendingDetail1.body.approval as { approvalInstanceId?: string })?.approvalInstanceId).toBe(round1Id);

      // Withdraw with optional reason -> 201, status=draft, links released (isActive=false), linkedProcurementKind=null
      const wd1 = await request(
        `/expense-claims/${claimId}/withdrawal`,
        "POST",
        { approvalInstanceId: round1Id, reason: "需要调整采购单" },
        users.employee.token
      );
      expect(wd1).toMatchObject({ status: 201, body: { id: claimId, status: "draft" } });
      expect(
        await ownerDb.expenseClaimProcurementLink.count({ where: { expenseClaimId: claimId, isActive: true } })
      ).toBe(0);
      expect(
        (await ownerDb.expenseClaim.findUniqueOrThrow({ where: { id: claimId } })).linkedProcurementKind
      ).toBeNull();
      const wd1Log = await ownerDb.approvalActionLog.findFirstOrThrow({
        where: { approvalInstanceId: round1Id, action: "withdraw" }
      });
      expect(wd1Log.comment).toBe("需要调整采购单");

      // Another employee can IMMEDIATELY link the freed gp1 (proves PG partial unique index released!)
      const otherClaimRes = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "reimbursement",
          projectId: projectA.id,
          paymentSubjectKind: "company",
          companyEntityId: company.id,
          generalProcurementIds: [gp1.id],
          reason: "抢占已释放的gp1",
          requestedAmountYuan: "100.00",
          lines: [
            {
              expenseCategory: "办公用品",
              occurredOn: "2026-12-20",
              purpose: "纸张",
              receiptCount: 1,
              amountYuan: "100.00",
              evidenceType: "invoice"
            }
          ]
        },
        users.employee_other.token
      );
      expect(otherClaimRes.status).toBe(201);
      // Clean up otherClaim draft so gp1 is free again
      const otherDetail = await request(`/expense-claims/${otherClaimRes.body.id}`, "GET", undefined, users.employee_other.token);
      expect(
        (
          await request(
            `/expense-claims/${otherClaimRes.body.id}/draft-deletion`,
            "POST",
            { expectedUpdatedAt: otherDetail.body.updatedAt },
            users.employee_other.token
          )
        ).status
      ).toBe(201);

      // =========================================================================
      // 2. Full-field draft edit on real PG16 + DB triggers:
      //    - Direct cross-kind procurement switch (general -> spot_material)
      //    - Attachment upload survives projectId switch (Project A -> Company Daily -> Project B)
      //    - Unauthorized projectId blocked (403)
      //    - claimType switch (reimbursement -> loan -> incidental_expense -> reimbursement)
      //      allocates new prefix code & records previousCode/newCode audit!
      // =========================================================================
      const afterWdDetail = await request(`/expense-claims/${claimId}`, "GET", undefined, users.employee.token);
      expect(afterWdDetail.body.closeProcurementOnApprove).toBe(false);

      // Attach gp2 first
      const attachGp2 = await request(
        `/expense-claims/${claimId}/draft`,
        "PATCH",
        {
          expectedUpdatedAt: afterWdDetail.body.updatedAt,
          reason: "先关联gp2",
          generalProcurementIds: [gp2.id]
        },
        users.employee.token
      );
      expect(attachGp2.status).toBe(200);

      // Direct cross-kind switch: general (gp2) -> spot_material (sp1) in ONE PATCH (tests 3-phase DB trigger!)
      const switchKind = await request(
        `/expense-claims/${claimId}/draft`,
        "PATCH",
        {
          expectedUpdatedAt: attachGp2.body.updatedAt,
          reason: "直接切换为零星材料采购sp1",
          spotProcurementIds: [sp1.id]
        },
        users.employee.token
      );
      expect(switchKind.status).toBe(200);
      expect(
        (await ownerDb.expenseClaim.findUniqueOrThrow({ where: { id: claimId } })).linkedProcurementKind
      ).toBe("spot_material");
      expect(
        await ownerDb.expenseClaimProcurementLink.count({
          where: { expenseClaimId: claimId, spotProcurementId: sp1.id, isActive: true }
        })
      ).toBe(1);

      // Upload a draft attachment on Project A
      const formData = new FormData();
      formData.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "receipt.png");
      const uploadRes = await request(
        `/expense-claims/${claimId}/draft-attachment-file-uploads`,
        "POST",
        formData,
        users.employee.token
      );
      expect(uploadRes.status).toBe(201);
      const attachRes = await request(
        `/expense-claims/${claimId}/attachments`,
        "POST",
        { fileId: uploadRes.body.id, category: "invoice" },
        users.employee.token
      );
      expect(attachRes.status).toBe(201);
      const detailWithAttach = await request(`/expense-claims/${claimId}`, "GET", undefined, users.employee.token);

      // Unauthorized project switch MUST fail 403
      const unauthProjRes = await request(
        `/expense-claims/${claimId}/draft`,
        "PATCH",
        {
          expectedUpdatedAt: detailWithAttach.body.updatedAt,
          reason: "切无权项目",
          projectId: projectUnauth.id
        },
        users.employee.token
      );
      expect(unauthProjRes.status).toBe(403);

      // Switch Project A -> Company Daily (projectId: null) with factWitnessUserId -> auto-releases sp1 link!
      const toCompanyDaily = await request(
        `/expense-claims/${claimId}/draft`,
        "PATCH",
        {
          expectedUpdatedAt: detailWithAttach.body.updatedAt,
          reason: "改为公司日常报销",
          projectId: null,
          factWitnessUserId: users.finance_director.id,
          paymentSubjectKind: "company",
          companyEntityId: company.id
        },
        users.employee.token
      );
      expect(toCompanyDaily.status).toBe(200);
      expect(
        await ownerDb.expenseClaimProcurementLink.count({ where: { expenseClaimId: claimId, isActive: true } })
      ).toBe(0);
      const dailyDetail = await request(`/expense-claims/${claimId}`, "GET", undefined, users.employee.token);
      expect(dailyDetail.body.projectId).toBeNull();
      expect(dailyDetail.body.factWitnessUserId).toBe(users.finance_director.id);
      expect((dailyDetail.body.attachments as unknown[]).length).toBe(1);

      // Switch Company Daily -> Project B: attachment download ticket succeeds for handler AND Project A-only manager is blocked (403)!
      const toProjectB = await request(
        `/expense-claims/${claimId}/draft`,
        "PATCH",
        {
          expectedUpdatedAt: toCompanyDaily.body.updatedAt,
          reason: "改为项目B报销",
          projectId: projectB.id,
          paymentSubjectKind: "company",
          companyEntityId: company.id
        },
        users.employee.token
      );
      expect(toProjectB.status).toBe(200);
      const projBDetail = await request(`/expense-claims/${claimId}`, "GET", undefined, users.employee.token);
      expect(projBDetail.body.projectId).toBe(projectB.id);
      expect(projBDetail.body.factWitnessUserId).toBeNull();
      expect((projBDetail.body.attachments as unknown[]).length).toBe(1);

      // Handler CAN obtain private download ticket and download original attachment after project switch
      const uploadedFileId = String(uploadRes.body.id);
      const handlerTicket = await request(
        `/files/${uploadedFileId}/download-ticket`,
        "POST",
        { downloadReason: "换项目后核对原发票" },
        users.employee.token
      );
      expect(handlerTicket.status).toBe(201);
      const ticketDownloadRes = await fetch(`${base}${String(handlerTicket.body.downloadUrl)}`, {
        headers: { authorization: `Bearer ${users.employee.token}` }
      });
      expect(ticketDownloadRes.status).toBe(200);
      expect(Buffer.from(await ticketDownloadRes.arrayBuffer())).toEqual(ONE_PIXEL_PNG);

      // Project A-only project_manager CANNOT read the claim (now on Project B) or download its attachment!
      const pmAClaimRead = await request(`/expense-claims/${claimId}`, "GET", undefined, users.project_manager_a_only.token);
      expect([403, 404]).toContain(pmAClaimRead.status);
      const pmAFileTicket = await request(
        `/files/${uploadedFileId}/download-ticket`,
        "POST",
        { downloadReason: "跨项目越权尝试" },
        users.project_manager_a_only.token
      );
      expect([403, 404]).toContain(pmAFileTicket.status);

      // Switch claimType: reimbursement (BX-) -> loan (JK-)
      const toLoan = await request(
        `/expense-claims/${claimId}/draft`,
        "PATCH",
        {
          expectedUpdatedAt: toProjectB.body.updatedAt,
          claimType: "loan",
          reason: "改作员工暂支借款",
          loanFundingChannel: "company",
          requestedAmountYuan: "345.60"
        },
        users.employee.token
      );
      expect(toLoan.status).toBe(200);
      expect(String(toLoan.body.code)).toMatch(/^JK-/);
      expect(toLoan.body.claimType).toBe("loan");
      expect(toLoan.body.requestedAmountCents).toBe("34560");
      expect(await ownerDb.expenseClaimLine.count({ where: { expenseClaimId: claimId } })).toBe(0);

      // >2 decimals on non-reimbursement requestedAmountYuan MUST fail 400
      const loanTooPrecise = await request(
        `/expense-claims/${claimId}/draft`,
        "PATCH",
        {
          expectedUpdatedAt: toLoan.body.updatedAt,
          reason: "非法四位小数借款",
          requestedAmountYuan: "345.678"
        },
        users.employee.token
      );
      expect(loanTooPrecise.status).toBe(400);

      // Switch claimType: loan (JK-) -> incidental_expense (LXFY-) using requestedAmountYuan
      const toIncidental = await request(
        `/expense-claims/${claimId}/draft`,
        "PATCH",
        {
          expectedUpdatedAt: toLoan.body.updatedAt,
          claimType: "incidental_expense",
          reason: "改作无合同零星费用",
          paymentSubjectKind: "company",
          companyEntityId: company.id,
          incidentalExpenseCategory: "temporary_service",
          payeeName: "物业公司",
          requestedAmountYuan: "412.30"
        },
        users.employee.token
      );
      expect(toIncidental.status).toBe(200);
      expect(String(toIncidental.body.code)).toMatch(/^LXFY-/);
      expect(toIncidental.body.requestedAmountCents).toBe("41230");

      // Direct-pay generalProcurementId incidental_expense draft edit (without incidentalExpenseCategory -> 200; with it -> 400)
      const gpDirect = await seedGp("DIRECT");
      const gpDirectDraft = await ownerDb.expenseClaim.create({
        data: {
          code: `LXFY-GP-${suffix}`,
          claimType: "incidental_expense",
          incidentalExpenseCategory: "procurement_office_supplies",
          generalProcurementId: gpDirect.id,
          generalProcurementRequestKey: randomUUID(),
          generalProcurementFingerprint: "a".repeat(64),
          projectId: projectA.id,
          companyEntityId: company.id,
          companyEntityNameSnapshot: company.name,
          paymentSubject: "company",
          paymentSubjectCompanyEntityId: company.id,
          paymentSubjectNameSnapshot: company.name,
          applicantUserId: users.employee.id,
          applicantNameSnapshot: users.employee.name,
          handledByUserId: users.employee.id,
          handledByNameSnapshot: users.employee.name,
          payeeNameSnapshot: "办公供应商",
          reason: "对公采购直付初始草稿",
          requestedAmountCents: 20000n,
          status: "draft"
        }
      });
      const gpDirectEditOk = await request(
        `/expense-claims/${gpDirectDraft.id}/draft`,
        "PATCH",
        {
          expectedUpdatedAt: gpDirectDraft.updatedAt.toISOString(),
          reason: "对公采购直付修改事由与金额",
          payeeName: "办公供应商",
          paymentSubjectKind: "company",
          companyEntityId: company.id,
          requestedAmountYuan: "188.50"
        },
        users.employee.token
      );
      expect(gpDirectEditOk.status).toBe(200);
      expect(gpDirectEditOk.body.requestedAmountCents).toBe("18850");
      const gpDirectEditCatBlocked = await request(
        `/expense-claims/${gpDirectDraft.id}/draft`,
        "PATCH",
        {
          expectedUpdatedAt: gpDirectEditOk.body.updatedAt,
          reason: "尝试传分类",
          incidentalExpenseCategory: "temporary_service"
        },
        users.employee.token
      );
      expect(gpDirectEditCatBlocked.status).toBe(400);

      // Switch back to reimbursement (BX-) for round 2 approval tests
      const backToReimb = await request(
        `/expense-claims/${claimId}/draft`,
        "PATCH",
        {
          expectedUpdatedAt: toIncidental.body.updatedAt,
          claimType: "reimbursement",
          reason: "改回项目B报销提交",
          paymentSubjectKind: "company",
          companyEntityId: company.id,
          requestedAmountYuan: "200.00",
          lines: [
            {
              expenseCategory: "交通费",
              occurredOn: "2026-12-20",
              purpose: "项目出差车费",
              receiptCount: 1,
              amountYuan: "200.00",
              evidenceType: "invoice"
            }
          ]
        },
        users.employee.token
      );
      expect(backToReimb.status).toBe(200);
      expect(String(backToReimb.body.code)).toMatch(/^BX-/);

      // =========================================================================
      // 3. Pre-first-approval guard + return_to_previous edge case + resubmit new round!
      // =========================================================================
      const submit2 = await request(`/expense-claims/${claimId}/submission`, "POST", {}, users.employee.token);
      expect(submit2.status).toBe(201);
      const round2Id = String(submit2.body.approvalInstanceId);

      // Node 0 (project_manager) approves
      const pmApprove = await request(
        `/expense-claims/${claimId}/approval`,
        "POST",
        { decision: "approve", approvalInstanceId: round2Id, approvalDutyIndex: 0 },
        users.project_manager.token
      );
      expect(pmApprove.status).toBe(201);

      // After first approval: canWithdrawApproval=false & POST /withdrawal -> 409!
      const detailAfterNode0 = await request(`/expense-claims/${claimId}`, "GET", undefined, users.employee.token);
      expect(detailAfterNode0.body.canWithdrawApproval).toBe(false);
      const wdAfterNode0 = await request(
        `/expense-claims/${claimId}/withdrawal`,
        "POST",
        { approvalInstanceId: round2Id },
        users.employee.token
      );
      expect(wdAfterNode0).toMatchObject({
        status: 409,
        body: { message: "已有审批人同意，当前不可自行撤回，请联系后续审批人退回" }
      });

      // Node 1 returns to previous node (back to node 0!) -> STILL cannot withdraw because ApprovalActionLog has 'approve' in round2!
      const round2State = await ownerDb.approvalInstance.findUniqueOrThrow({ where: { id: round2Id } });
      const node1Role = ((round2State.frozenNodes as Array<{ roleKeys: string[] }>)[1]?.roleKeys ?? [])[0]!;
      const node1Token = users[node1Role]!.token;
      const returnPrev = await request(
        `/expense-claims/${claimId}/approval`,
        "POST",
        { decision: "return_to_previous", comment: "请项目经理复核", approvalInstanceId: round2Id, approvalDutyIndex: 1 },
        node1Token
      );
      expect(returnPrev.status).toBe(201);
      const round2AfterReturnPrev = await ownerDb.approvalInstance.findUniqueOrThrow({ where: { id: round2Id } });
      expect(round2AfterReturnPrev.currentNodeIndex).toBe(0);

      const detailAfterReturnPrev = await request(`/expense-claims/${claimId}`, "GET", undefined, users.employee.token);
      expect(detailAfterReturnPrev.body.canWithdrawApproval).toBe(false);
      const wdAfterReturnPrev = await request(
        `/expense-claims/${claimId}/withdrawal`,
        "POST",
        { approvalInstanceId: round2Id },
        users.employee.token
      );
      expect(wdAfterReturnPrev).toMatchObject({
        status: 409,
        body: { message: "已有审批人同意，当前不可自行撤回，请联系后续审批人退回" }
      });

      // Node 0 returns to applicant -> draft -> resubmit creates round 3 -> CAN withdraw before first approval (no reason!)
      const returnApp = await request(
        `/expense-claims/${claimId}/approval`,
        "POST",
        { decision: "return_to_applicant", comment: "请补充发票", approvalInstanceId: round2Id, approvalDutyIndex: 0 },
        users.project_manager.token
      );
      expect(returnApp.status).toBe(201);
      const submit3 = await request(`/expense-claims/${claimId}/submission`, "POST", {}, users.employee.token);
      expect(submit3.status).toBe(201);
      const round3Id = String(submit3.body.approvalInstanceId);
      expect(round3Id).not.toBe(round2Id);
      const detailRound3 = await request(`/expense-claims/${claimId}`, "GET", undefined, users.employee.token);
      expect(detailRound3.body.canWithdrawApproval).toBe(true);

      // Concurrent race on round 3: withdraw vs node 0 approve simultaneously!
      const [raceWd, raceApprove] = await Promise.all([
        request(`/expense-claims/${claimId}/withdrawal`, "POST", { approvalInstanceId: round3Id }, users.employee.token),
        request(
          `/expense-claims/${claimId}/approval`,
          "POST",
          { decision: "approve", approvalInstanceId: round3Id, approvalDutyIndex: 0 },
          users.project_manager.token
        )
      ]);
      const raceStatuses = [raceWd.status, raceApprove.status].sort((a, b) => a - b);
      expect(raceStatuses[0]).toBe(201);
      expect([400, 409]).toContain(raceStatuses[1]);
      const dbClaimAfterRace = await ownerDb.expenseClaim.findUniqueOrThrow({ where: { id: claimId } });
      const dbRound3AfterRace = await ownerDb.approvalInstance.findUniqueOrThrow({ where: { id: round3Id } });
      const approveCountR3 = await ownerDb.approvalActionLog.count({ where: { approvalInstanceId: round3Id, action: "approve" } });
      const withdrawCountR3 = await ownerDb.approvalActionLog.count({ where: { approvalInstanceId: round3Id, action: "withdraw" } });
      if (raceWd.status === 201) {
        expect(dbClaimAfterRace.status).toBe("draft");
        expect(dbRound3AfterRace.status).toBe("withdrawn");
        expect(approveCountR3).toBe(0);
        expect(withdrawCountR3).toBe(1);
      } else {
        expect(dbClaimAfterRace.status).toBe("approval_pending");
        expect(dbRound3AfterRace.status).toBe("in_progress");
        expect(approveCountR3).toBe(1);
        expect(withdrawCountR3).toBe(0);
      }

      // =========================================================================
      // 4. Proxy dual-withdraw & edit boundary on real PG16
      // =========================================================================
      const proxyCreate = await request(
        "/expense-claims",
        "POST",
        {
          claimType: "reimbursement",
          projectId: projectA.id,
          paymentSubjectKind: "company",
          companyEntityId: company.id,
          applicantUserId: users.employee.id,
          reason: "综合部代办报销双撤回测试",
          requestedAmountYuan: "150.00",
          lines: [
            {
              expenseCategory: "差旅费",
              occurredOn: "2026-12-20",
              purpose: "代办差旅",
              receiptCount: 1,
              amountYuan: "150.00",
              evidenceType: "invoice"
            }
          ]
        },
        users.comprehensive_staff.token
      );
      expect(proxyCreate.status).toBe(201);
      const proxyClaimId = String(proxyCreate.body.id);
      const proxySubmit = await request(`/expense-claims/${proxyClaimId}/submission`, "POST", {}, users.comprehensive_staff.token);
      expect(proxySubmit.status).toBe(201);
      const proxyRoundId = String(proxySubmit.body.approvalInstanceId);

      // Both handler (comprehensive_staff) and actual applicant (employee) see canWithdrawApproval=true
      const handlerView = await request(`/expense-claims/${proxyClaimId}`, "GET", undefined, users.comprehensive_staff.token);
      const applicantView = await request(`/expense-claims/${proxyClaimId}`, "GET", undefined, users.employee.token);
      expect(handlerView.body.canWithdrawApproval).toBe(true);
      expect(applicantView.body.canWithdrawApproval).toBe(true);

      // Actual applicant withdraws!
      const applicantWithdraw = await request(
        `/expense-claims/${proxyClaimId}/withdrawal`,
        "POST",
        { approvalInstanceId: proxyRoundId },
        users.employee.token
      );
      expect(applicantWithdraw).toMatchObject({ status: 201, body: { id: proxyClaimId, status: "draft" } });

      // Handler stays comprehensive_staff; actual applicant CANNOT edit draft (403); handler CAN edit draft (200)
      const applicantDraftView = await request(`/expense-claims/${proxyClaimId}`, "GET", undefined, users.employee.token);
      expect(applicantDraftView.body.canEditReturnedDraft).toBe(false);
      const applicantEditAttempt = await request(
        `/expense-claims/${proxyClaimId}/draft`,
        "PATCH",
        { expectedUpdatedAt: applicantDraftView.body.updatedAt, reason: "越权改稿" },
        users.employee.token
      );
      expect(applicantEditAttempt.status).toBe(403);

      const handlerDraftView = await request(`/expense-claims/${proxyClaimId}`, "GET", undefined, users.comprehensive_staff.token);
      expect(handlerDraftView.body.canEditReturnedDraft).toBe(true);
      const handlerEdit = await request(
        `/expense-claims/${proxyClaimId}/draft`,
        "PATCH",
        { expectedUpdatedAt: handlerDraftView.body.updatedAt, reason: "原经办人修改代办草稿" },
        users.comprehensive_staff.token
      );
      expect(handlerEdit.status).toBe(200);

      // =========================================================================
      // 5. Contract Payment Request (payment_request) serialV1 withdraw + concurrency race!
      // =========================================================================
      const contract = await ownerDb.contract.create({
        data: {
          code: `HT-W1-${suffix}`,
          projectId: projectA.id,
          name: "Wave1测试合同",
          counterparty: "测试供应商",
          contractTypeKey: "generic_contract"
        }
      });
      const contractVer = await ownerDb.contractVersion.create({
        data: {
          contractId: contract.id,
          versionNo: 1,
          changeType: "original",
          status: "effective",
          amountCents: 100000n,
          draftData: {},
          templateSnapshot: {},
          clauseSnapshot: {},
          effectiveAt: new Date("2026-10-01"),
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: company.id,
          companyEntityNameSnapshot: company.name,
          companyEntityCreditCodeSnapshot: company.unifiedSocialCreditCode ?? "91530100W1TEST0001",
          settlementMode: "direct_payment",
          settlementModeSource: "contract_director",
          settlementModeConfirmedAt: new Date("2026-10-01"),
          settlementModeConfirmedByUserId: users.contract_director.id
        }
      });
      const terms = await ownerDb.paymentTermsVersion.create({
        data: {
          contractId: contract.id,
          contractVersionId: contractVer.id,
          versionNo: 1,
          status: "effective",
          originalText: "预付50%"
        }
      });
      await ownerDb.paymentTermsStage.create({
        data: {
          paymentTermsVersionId: terms.id,
          name: "预付款",
          stageType: "advance",
          basis: "contract_amount",
          ratioBps: 5000,
          triggerAnchor: "contract_effective",
          triggerEvent: "contract_effective",
          dueDays: 0,
          originalText: "生效后预付50%"
        }
      });
      const createPay = await request(
        "/payments",
        "POST",
        {
          code: `FK-W1-${suffix}`,
          contractVersionId: contractVer.id,
          paymentTermsVersionId: terms.id,
          sourceType: "contract_advance",
          requestedAmountCents: "20000",
          paymentMatter: "Wave1串联付款撤回测试",
          amountCalculationExplanation: "按合同预付阶段申请"
        },
        users.contract_staff.token
      );
      expect({ status: createPay.status, ...(createPay.status !== 201 ? { body: createPay.body } : {}) }).toEqual({ status: 201 });
      const paymentId = String(createPay.body.id);

      // GET /payments/:id MUST return withdraw_approval enabled AND withdrawApprovalContext.expectedApprovalInstanceId
      const payDetail1 = await request(`/payments/${paymentId}`, "GET", undefined, users.contract_staff.token);
      expect(payDetail1.status).toBe(200);
      const payWithdrawCtx = payDetail1.body.withdrawApprovalContext as { expectedApprovalInstanceId?: string } | undefined;
      expect(payWithdrawCtx?.expectedApprovalInstanceId).toEqual(expect.any(String));
      const payRound1Id = payWithdrawCtx!.expectedApprovalInstanceId!;
      const payActions1 = payDetail1.body.availableActions as Array<{ key: string; enabled: boolean }>;
      expect(payActions1.find((a) => a.key === "withdraw_approval")?.enabled).toBe(true);

      // Missing or wrong expectedApprovalInstanceId -> 409!
      expect(
        (await request(`/payments/${paymentId}/approval-withdrawal`, "POST", {}, users.contract_staff.token)).status
      ).toBe(409);
      expect(
        (
          await request(
            `/payments/${paymentId}/approval-withdrawal`,
            "POST",
            { expectedApprovalInstanceId: "wrong-round-id" },
            users.contract_staff.token
          )
        ).status
      ).toBe(409);

      // Valid expectedApprovalInstanceId (optional reason omitted!) -> 201, status=draft!
      const payWd1 = await request(
        `/payments/${paymentId}/approval-withdrawal`,
        "POST",
        { expectedApprovalInstanceId: payRound1Id },
        users.contract_staff.token
      );
      expect(payWd1).toMatchObject({ status: 201, body: { status: "draft" } });

      // Revise and re-submit (round 2)
      const payDetailAfterWd = await request(`/payments/${paymentId}`, "GET", undefined, users.contract_staff.token);
      const revCtx = payDetailAfterWd.body.revisionSubmissionContext as { expectedUpdatedAt: string };
      const reviseRes = await request(
        `/payments/${paymentId}/revision-submission`,
        "POST",
        {
          expectedUpdatedAt: revCtx.expectedUpdatedAt,
          requestedAmountCents: "25000",
          paymentMatter: "撤回重提付款测试",
          amountCalculationExplanation: "更新金额重提"
        },
        users.contract_staff.token
      );
      expect(reviseRes.status).toBe(201);

      // Node 0 approves round 2 -> withdraw_approval disabled & POST /approval-withdrawal -> 409!
      const pmPayDetail = await request(`/payments/${paymentId}`, "GET", undefined, users.project_manager.token);
      const pmReviewCtx = pmPayDetail.body.reviewApprovalContext as {
        expectedPaymentUpdatedAt: string;
        expectedApprovalInstanceId: string;
        expectedNodeIndex: number;
        expectedApprovalUpdatedAt: string;
      };
      expect(pmReviewCtx).toBeTruthy();
      const payRound2Id = pmReviewCtx.expectedApprovalInstanceId;
      expect(payRound2Id).not.toBe(payRound1Id);

      const pmPayApprove = await request(
        `/payments/${paymentId}/approval`,
        "POST",
        {
          decision: "approve",
          expectedPaymentUpdatedAt: pmReviewCtx.expectedPaymentUpdatedAt,
          expectedApprovalInstanceId: pmReviewCtx.expectedApprovalInstanceId,
          expectedNodeIndex: pmReviewCtx.expectedNodeIndex,
          expectedApprovalUpdatedAt: pmReviewCtx.expectedApprovalUpdatedAt
        },
        users.project_manager.token
      );
      expect({ status: pmPayApprove.status, ...(pmPayApprove.status !== 201 ? { body: pmPayApprove.body } : {}) }).toEqual({ status: 201 });

      const payDetailAfterNode0 = await request(`/payments/${paymentId}`, "GET", undefined, users.contract_staff.token);
      const payActionsAfterNode0 = payDetailAfterNode0.body.availableActions as Array<{ key: string; enabled: boolean }>;
      expect(payActionsAfterNode0.find((a) => a.key === "withdraw_approval")?.enabled).toBe(false);
      expect(payDetailAfterNode0.body.withdrawApprovalContext).toBeUndefined();

      const payWdBlocked = await request(
        `/payments/${paymentId}/approval-withdrawal`,
        "POST",
        { expectedApprovalInstanceId: payRound2Id },
        users.contract_staff.token
      );
      expect(payWdBlocked).toMatchObject({
        status: 409,
        body: { message: "已有审批人同意，当前不可自行撤回，请联系后续审批人退回" }
      });
    } finally {
      await app.close().catch(() => {});
      await ownerDb.$disconnect().catch(() => {});
    }
  },
  120_000
);
