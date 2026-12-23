import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { hash } from "bcryptjs";
import { randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { apiJsonReplacer } from "../api-json-replacer";
import { AppModule } from "../app.module";
import { ApprovalSmsService } from "../approval/approval-sms.service";
import { PrismaService } from "../database/prisma.service";
import { SettlementService } from "../settlement/settlement.service";
import { createApiValidationPipe } from "../validation/api-validation";

const enabled = process.env.RUN_SIMPLE_TAKEOVER_E2E_PG16 === "1";

const ALL_ROLES = [
  "contract_staff",
  "contract_director",
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "comprehensive_director",
  "material_director",
  "project_manager",
  "deputy_general_manager",
  "general_manager",
  "chairman"
] as const;

type Role = (typeof ALL_ROLES)[number];
type Actor = { id: string; phone: string; token: string };

const describePg = enabled ? describe : describe.skip;

describePg("历史合同极简接管端到端贯通验证（真实 NestJS HTTP + PostgreSQL 16）", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let settlements: SettlementService;
  let baseUrl: string;
  let projectId: string;
  let companyEntityId: string;
  let templateVersionId: string;
  const password = `Pass-${randomUUID().slice(0, 8)}!`;
  const actors = {} as Record<Role, Actor>;
  const smsCalls: Array<{ phone: string; businessLabel: string; nodeName: string }> = [];

  beforeAll(async () => {
    const mockSms = {
      available: jest.fn(() => true),
      send: jest.fn(async (phone: string, businessLabel: string, nodeName: string) => {
        smsCalls.push({ phone, businessLabel, nodeName });
        return { sent: true };
      })
    };

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule]
    })
      .overrideProvider(ApprovalSmsService)
      .useValue(mockSms)
      .compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.getHttpAdapter().getInstance().set("json replacer", apiJsonReplacer);
    app.useGlobalPipes(createApiValidationPipe());
    await app.listen(0, "127.0.0.1");
    baseUrl = await app.getUrl();
    prisma = app.get(PrismaService);
    settlements = app.get(SettlementService);

    const suffix = randomUUID().slice(0, 8);
    const project = await prisma.project.create({
      data: {
        code: `SIMP-TK-${suffix}`,
        name: `极简历史接管验证项目-${suffix}`
      }
    });
    projectId = project.id;

    const company = await prisma.companyEntity.create({
      data: {
        name: `云南建工合成签约主体-${suffix}`,
        unifiedSocialCreditCode: `91530100${suffix.toUpperCase()}01`,
        dataStatus: "complete",
        isActive: true
      }
    });
    companyEntityId = company.id;

    const passwordHash = await hash(password, 4);
    for (const role of ALL_ROLES) {
      const phone = `199${randomUUID().replace(/\D/gu, "").slice(0, 8)}`;
      const user = await prisma.user.create({
        data: {
          name: `E2E-${role}-${suffix}`,
          phone,
          passwordHash,
          mustChangePassword: false,
          isActive: true
        }
      });
      const position = await prisma.position.upsert({
        where: { key: role },
        create: { key: role, name: role },
        update: {}
      });
      // Project-scoped for project_manager; global for company roles, plus roster membership.
      await prisma.userPosition.create({
        data: {
          userId: user.id,
          positionId: position.id,
          ...(role === "project_manager" ? { projectId } : {})
        }
      });
      await prisma.projectRosterMember.create({
        data: { projectId, userId: user.id }
      });

      const login = await fetch(`${baseUrl}/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ phone, password })
      });
      expect(login.status).toBe(201);
      const session = (await login.json()) as { tokens: { accessToken: string } };
      actors[role] = { id: user.id, phone, token: session.tokens.accessToken };
    }

    // Configure project's construction enterprise & participating company (required by PG16 operating-profile trigger).
    const effectiveFrom = new Date("2025-01-01T00:00:00.000Z");
    const creditCode = `91530100${suffix.toUpperCase()}99`;
    const party = await prisma.businessParty.create({
      data: {
        name: `云南建工合成施工企业-${suffix}`,
        normalizedName: `云南建工合成施工企业-${suffix}`,
        unifiedSocialCreditCode: creditCode,
        createdByUserId: actors.contract_staff.id
      }
    });
    const partyVersion = await prisma.businessPartyVersion.create({
      data: {
        businessPartyId: party.id,
        versionNo: 1,
        createdByUserId: actors.contract_staff.id,
        snapshot: { name: party.name, unifiedSocialCreditCode: creditCode }
      }
    });
    await prisma.projectAffiliateAssignment.create({
      data: {
        projectId,
        businessPartyId: party.id,
        businessPartyVersionId: partyVersion.id,
        affiliateNameSnapshot: party.name,
        affiliateCreditCodeSnapshot: creditCode,
        effectiveFrom,
        changeReason: "E2E 测试施工企业",
        assignedByUserId: actors.contract_staff.id
      }
    });
    const companyVersion = await prisma.companyEntityVersion.create({
      data: {
        companyEntityId,
        versionNo: 1,
        name: company.name,
        unifiedSocialCreditCode: company.unifiedSocialCreditCode!,
        isActive: true,
        action: "create",
        actorUserId: actors.contract_staff.id
      }
    });
    await prisma.companyEntity.update({
      where: { id: companyEntityId },
      data: { currentVersionNo: 1 }
    });
    await prisma.projectParticipatingCompany.create({
      data: {
        projectId,
        companyEntityId,
        companyEntityVersionId: companyVersion.id,
        companyNameSnapshot: company.name,
        companyCreditCodeSnapshot: company.unifiedSocialCreditCode!,
        effectiveFrom,
        changeReason: "E2E 测试参与公司",
        addedByUserId: actors.contract_staff.id
      }
    });

    // Seed a confirmed upstream owner settlement so the project has downstream settlement quota.
    const upstreamVoucher = await prisma.fileObject.create({
      data: {
        bucket: "local",
        objectKey: `e2e/upstream-settlement-${suffix}.pdf`,
        originalName: `upstream-settlement-${suffix}.pdf`,
        mimeType: "application/pdf",
        sizeBytes: 32,
        contentSha256: randomUUID().replace(/-/gu, "") + randomUUID().replace(/-/gu, ""),
        uploadedByUserId: actors.contract_director.id
      }
    });
    await prisma.projectUpstreamSettlement.create({
      data: {
        projectId,
        settledAt: new Date("2025-12-01T00:00:00.000Z"),
        reportedAmountCents: 50_000_000n,
        approvedAmountCents: 50_000_000n,
        approvingPartyName: "合成业主建设单位",
        periodLabel: "2025年12月产值批复",
        voucherFileId: upstreamVoucher.id,
        fileContentSha256Snapshot: upstreamVoucher.contentSha256,
        recordedByUserId: actors.contract_staff.id,
        status: "legacy_recorded"
      }
    });

    // Ensure a published settlement template version exists for material_purchase settlement creation.
    const existingTemplate = await prisma.settlementTemplateVersion.findFirst({
      where: { status: "published" },
      select: { id: true }
    });
    if (existingTemplate) {
      templateVersionId = existingTemplate.id;
    } else {
      const dummyXlsx = await prisma.fileObject.create({
        data: {
          bucket: "local",
          objectKey: `e2e/settlement-template-${suffix}.xlsx`,
          originalName: `settlement-template-${suffix}.xlsx`,
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          sizeBytes: 16,
          contentSha256: randomUUID().replace(/-/gu, "") + randomUUID().replace(/-/gu, ""),
          uploadedByUserId: actors.contract_director.id
        }
      });
      const template = await prisma.settlementTemplate.create({
        data: {
          code: `ST-E2E-${suffix}`,
          name: "E2E 材料结算模板",
          createdByUserId: actors.contract_director.id
        }
      });
      const tv = await prisma.settlementTemplateVersion.create({
        data: {
          settlementTemplateId: template.id,
          versionNo: 1,
          status: "published",
          xlsxFileId: dummyXlsx.id,
          compatibleContractTypeKeys: ["material_purchase"],
          compatibleAmountRoles: ["included", "reference"],
          compatiblePricingModes: ["tax_inclusive", "tax_exclusive"],
          columnSchema: {},
          printRules: {},
          evidenceRules: {},
          anomalyRules: {},
          publishedByUserId: actors.contract_director.id,
          publishedAt: new Date()
        }
      });
      templateVersionId = tv.id;
    }
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  async function api<T = unknown>(
    role: Role,
    route: string,
    method = "GET",
    body?: unknown,
    extraHeaders?: Record<string, string>
  ) {
    const response = await fetch(`${baseUrl}${route}`, {
      method,
      headers: {
        authorization: `Bearer ${actors[role].token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...extraHeaders
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const text = await response.text();
    let parsed: T;
    try {
      parsed = JSON.parse(text) as T;
    } catch {
      parsed = text as unknown as T;
    }
    return { status: response.status, body: parsed };
  }

  async function makeSamplePdfBytes(label: string) {
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText(`Signed Historical Contract ${label}`);
    return Buffer.from(await pdf.save());
  }

  it("完整贯通：录入(期初不填+清单+扫描件) → 推送财务 → 财务专员填写/核对 → 主管退回重提 → 财务主管确认 → 主管归档 → 台账与扫描件下载 → 新建结算 → 新建付款", async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const paperContractNo = `HT-HIST-${suffix}`;
    const contractName = `历史钢筋混凝土采购合同-${suffix}`;

    const initialBill = {
      columns: [
        { id: "name", name: "名称", type: "text", systemKey: "name", locked: true },
        { id: "spec", name: "规格型号", type: "text", systemKey: "spec", locked: true },
        { id: "unit", name: "单位", type: "text", systemKey: "unit", locked: true },
        { id: "quantity", name: "数量", type: "number", systemKey: "quantity", locked: true },
        { id: "taxRate", name: "税率(%)", type: "number", systemKey: "taxRate", locked: true },
        { id: "unitPriceInclTax", name: "含税单价(元)", type: "number", systemKey: "unitPriceInclTax", locked: true },
        { id: "amountInclTax", name: "含税合价(元)", type: "number", systemKey: "amountInclTax", locked: true }
      ],
      rows: [
        {
          id: "row-steel",
          cells: {
            name: "HRB400E 螺纹钢",
            spec: "Φ16",
            unit: "吨",
            quantity: 20,
            taxRate: 13,
            unitPriceInclTax: 4000,
            amountInclTax: 80000
          }
        },
        {
          id: "row-concrete",
          cells: {
            name: "C30 商品混凝土",
            spec: "泵送",
            unit: "立方米",
            quantity: 50,
            taxRate: 13,
            unitPriceInclTax: 400,
            amountInclTax: 20000
          }
        }
      ],
      totalAmountExclTaxYuan: 88495.58,
      totalTaxAmountYuan: 11504.42,
      totalAmountInclTaxYuan: 100000,
      totalAmountYuan: 100000
    };

    // 1. 经办人创建历史合同接管草稿（不填期初金额，由财务专员/主管填写与核对）
    const created = await api<{
      takeover: { id: string; contractId: string; contractVersionId: string; takeoverStatus: string };
      readiness: { canSubmitReview: boolean; missingForReview: string[] };
    }>("contract_staff", "/contract-takeovers/simple", "POST", {
      projectId,
      form: {
        contractName,
        contractNo: paperContractNo,
        contractTypeKey: "material_purchase",
        contractRelationship: "in_ledger",
        partyA: { companyId: companyEntityId, name: "云南建工合成签约主体" },
        partyB: { name: "云南兴达建材供应有限公司", contactName: "王经理", contactPhone: "13900008888" },
        amountYuan: 100000,
        taxRatePercent: "13",
        invoiceType: "vat_special",
        pricingMode: "fixed_unit_price",
        signDate: "2025-10-15",
        paymentTermsText: "按月对账结算后30日内支付80%，竣工验收后付至97%"
      },
      historicalSettledYuan: 20000,
      notionBill: initialBill
    });
    expect(created.status).toBe(201);
    expect(created.body.takeover.takeoverStatus).toBe("draft");
    expect(created.body.readiness.canSubmitReview).toBe(false); // 尚未上传已签扫描件

    const takeoverId = created.body.takeover.id;
    const contractId = created.body.takeover.contractId;
    const contractVersionId = created.body.takeover.contractVersionId;

    // 1b. 导出再导入 Excel 清单
    const exportRes = await fetch(`${baseUrl}/contract-takeovers/simple/${takeoverId}/bill/export-xlsx`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${actors.contract_staff.token}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({ notionBill: initialBill, contractName })
    });
    expect(exportRes.status).toBe(201);
    const xlsxBytes = Buffer.from(await exportRes.arrayBuffer());
    expect(xlsxBytes.length).toBeGreaterThan(500);

    const importForm = new FormData();
    importForm.append(
      "file",
      new Blob([xlsxBytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
      "bill.xlsx"
    );
    const importRes = await fetch(`${baseUrl}/contract-takeovers/simple/${takeoverId}/bill/import-xlsx`, {
      method: "POST",
      headers: { authorization: `Bearer ${actors.contract_staff.token}` },
      body: importForm
    });
    expect(importRes.status).toBe(201);
    const importedBody = (await importRes.json()) as { notionBill: { rows: unknown[] } };
    expect(importedBody.notionBill.rows.length).toBe(2);

    // 1c. 上传已签合同扫描件（PDF）
    const pdfBytes = await makeSamplePdfBytes(suffix);
    const scanForm = new FormData();
    scanForm.append("file", new Blob([pdfBytes], { type: "application/pdf" }), `已签合同-${suffix}.pdf`);
    const uploadRes = await fetch(`${baseUrl}/contract-takeovers/simple/${takeoverId}/files`, {
      method: "POST",
      headers: { authorization: `Bearer ${actors.contract_staff.token}` },
      body: scanForm
    });
    expect(uploadRes.status).toBe(201);
    const uploadedScan = (await uploadRes.json()) as {
      file: { id: string; originalName: string };
      signedScans: Array<{ id: string }>;
      readiness: { canSubmitReview: boolean };
    };
    expect(uploadedScan.signedScans).toHaveLength(1);
    expect(uploadedScan.readiness.canSubmitReview).toBe(true);
    const signedScanFileId = uploadedScan.file.id;

    // 2. 经办人推送财务核对（状态进入 pending_cashier，入队出纳补录待办与首页工作台待办）
    smsCalls.length = 0;
    const submitted1 = await api<{ takeover: { takeoverStatus: string } }>(
      "contract_staff",
      `/contract-takeovers/simple/${takeoverId}/submit-review`,
      "POST"
    );
    expect(submitted1.status).toBe(201);
    expect(submitted1.body.takeover.takeoverStatus).toBe("pending_cashier");
    expect(smsCalls).toHaveLength(0);

    // 验证出纳（finance_staff）可在首页工作台看到直达链接待办且合同分类不为“无合同业务”
    const cashierWork = await api<{ queues: { pending: Array<{ id: string; nextAction: string; targetPath: string; contractRelationshipLabel?: string }> } }>(
      "finance_staff",
      "/me/work-items"
    );
    expect(cashierWork.status).toBe(200);
    const cashierItem = cashierWork.body.queues.pending.find(item => item.id === `takeover-cashier:${takeoverId}`);
    expect(cashierItem).toMatchObject({
      targetPath: `/历史合同接管?takeoverId=${encodeURIComponent(takeoverId)}`
    });
    expect(cashierItem?.contractRelationshipLabel).not.toBe("无合同业务");

    // 会计（finance_accountant）全局只读，禁止提交出纳或财务复核写操作
    expect(
      (await api("finance_accountant", `/contract-takeovers/simple/${takeoverId}/cashier-submit`, "POST", {
        historicalPaidYuan: 10000,
        confirmationPassword: password
      })).status
    ).toBe(403);
    expect(
      (await api("finance_accountant", `/contract-takeovers/simple/${takeoverId}/finance-confirm`, "POST", {
        historicalSettledYuan: 20000,
        historicalPaidYuan: 10000,
        confirmationPassword: password
      })).status
    ).toBe(403);

    // 2a. 出纳填报历史期初已付金额并流转至财务主管复核（pending_finance_review）
    const cashierSubmitted1 = await api<{
      takeover: {
        takeoverStatus: string;
        historicalPaidYuan: number;
        cashierFilledByName: string | null;
        cashierFilledAt: string | null;
      };
    }>("finance_staff", `/contract-takeovers/simple/${takeoverId}/cashier-submit`, "POST", {
      historicalPaidYuan: 10000,
      confirmationPassword: password
    });
    expect(cashierSubmitted1.status).toBe(201);
    expect(cashierSubmitted1.body.takeover).toMatchObject({
      takeoverStatus: "pending_finance_review",
      historicalPaidYuan: 10000
    });
    expect(cashierSubmitted1.body.takeover.cashierFilledByName).toBeTruthy();
    expect(cashierSubmitted1.body.takeover.cashierFilledAt).toBeTruthy();

    // 验证财务主管可在待办中看到待复核单据
    const financeWork = await api<{ queues: { pending: Array<{ id: string; nextAction: string; targetPath: string; contractRelationshipLabel?: string }> } }>(
      "finance_director",
      "/me/work-items"
    );
    expect(financeWork.status).toBe(200);
    const financeItem = financeWork.body.queues.pending.find(item => item.id === `takeover:${takeoverId}`);
    expect(financeItem).toMatchObject({
      targetPath: `/历史合同接管?takeoverId=${encodeURIComponent(takeoverId)}`
    });
    expect(financeItem?.contractRelationshipLabel).not.toBe("无合同业务");

    // 2b. 财务主管核对并确认历史期初金额转合同部主管（pending_review；财务主管不可改金额，仅复核确认）
    smsCalls.length = 0;
    const financeConfirmed1 = await api<{
      takeover: {
        takeoverStatus: string;
        historicalSettledYuan: number;
        historicalPaidYuan: number;
        financeConfirmedByName: string | null;
        financeConfirmedAt: string | null;
      };
    }>("finance_director", `/contract-takeovers/simple/${takeoverId}/finance-confirm`, "POST", {
      confirmationPassword: password
    });
    expect(financeConfirmed1.status).toBe(201);
    expect(financeConfirmed1.body.takeover).toMatchObject({
      takeoverStatus: "pending_review",
      historicalSettledYuan: 20000,
      historicalPaidYuan: 10000
    });
    expect(financeConfirmed1.body.takeover.financeConfirmedByName).toBeTruthy();
    expect(financeConfirmed1.body.takeover.financeConfirmedAt).toBeTruthy();
    expect(smsCalls).toHaveLength(0);
    const directorDutyNotices = await prisma.auditLog.findMany({
      where: {
        businessType: "independent_rejection_duty_notification",
        businessId: takeoverId
      }
    });
    const directorRecipientIds = directorDutyNotices
      .filter(row => {
        const meta = row.metadata as Record<string, unknown> | null;
        return meta?.kind === "duty" && meta?.reviewKind === "contract_simple_takeover_review";
      })
      .map(row => (row.metadata as Record<string, unknown> | null)?.recipientId);
    expect(directorRecipientIds).toContain(actors.contract_director.id);

    // 验证合同部主管首页待办真实展示“财务已核，复核归档”并直达详情页
    const directorWork = await api<{ queues: { pending: Array<{ id: string; nextAction: string; targetPath: string }> } }>(
      "contract_director",
      "/me/work-items"
    );
    expect(directorWork.status).toBe(200);
    expect(directorWork.body.queues.pending.find(item => item.id === `takeover:${takeoverId}`)).toMatchObject({
      nextAction: "财务已核，复核归档",
      targetPath: `/历史合同接管?takeoverId=${encodeURIComponent(takeoverId)}`
    });

    // 3. 合同部主管退回修改（必填退回原因，清空财务确认状态）
    const rejected = await api<{ takeover: { takeoverStatus: string; reviewComment: string } }>(
      "contract_director",
      `/contract-takeovers/simple/${takeoverId}/reject-review`,
      "POST",
      { reason: "请补充钢材规格备注并核对付款条件", returnTarget: "applicant" }
    );
    expect(rejected.status).toBe(201);
    expect(rejected.body.takeover.takeoverStatus).toBe("returned");
    expect(rejected.body.takeover.reviewComment).toBe("请补充钢材规格备注并核对付款条件");

    // 4. 经办人修改保存并重新提交 -> 出纳补录已付 -> 财务主管确认期初金额并转合同部主管
    const updated = await api<{ takeover: { takeoverStatus: string } }>(
      "contract_staff",
      `/contract-takeovers/simple/${takeoverId}`,
      "PUT",
      {
        form: {
          contractName,
          contractNo: paperContractNo,
          contractTypeKey: "material_purchase",
          contractRelationship: "in_ledger",
          partyA: { companyId: companyEntityId, name: "云南建工合成签约主体" },
          partyB: { name: "云南兴达建材供应有限公司", contactName: "王经理", contactPhone: "13900008888" },
          amountYuan: 100000,
          taxRatePercent: "13",
          invoiceType: "vat_special",
          pricingMode: "fixed_unit_price",
          signDate: "2025-10-15",
          paymentTermsText: "按月对账结算后30日内支付85%，竣工验收后付至97%"
        },
        notionBill: initialBill
      }
    );
    expect(updated.status).toBe(200);

    const submitted2 = await api<{ takeover: { takeoverStatus: string } }>(
      "contract_staff",
      `/contract-takeovers/simple/${takeoverId}/submit-review`,
      "POST"
    );
    expect(submitted2.status).toBe(201);
    expect(submitted2.body.takeover.takeoverStatus).toBe("pending_cashier");

    expect(
      (await api("finance_staff", `/contract-takeovers/simple/${takeoverId}/cashier-submit`, "POST", {
        historicalPaidYuan: 10000,
        confirmationPassword: password
      })).status
    ).toBe(201);

    const financeConfirmed2 = await api<{ takeover: { takeoverStatus: string; historicalSettledYuan: number; historicalPaidYuan: number } }>(
      "finance_director",
      `/contract-takeovers/simple/${takeoverId}/finance-confirm`,
      "POST",
      { confirmationPassword: password }
    );
    expect(financeConfirmed2.status).toBe(201);
    expect(financeConfirmed2.body.takeover.takeoverStatus).toBe("pending_review");

    // 5. 合同部主管复核通过并同事务归档生效
    const approved = await api<{
      takeover: { takeoverStatus: string; historicalInitialSettlementId: string | null };
      contract: { code: string | null };
      version: { status: string; effectiveAt: string | null; taxFactsFrozenAt: string | null };
    }>("contract_director", `/contract-takeovers/simple/${takeoverId}/approve-review`, "POST", {
      confirmationPassword: password
    });
    if (approved.status !== 201) throw new Error(`approveReview failed: ${approved.status} ${JSON.stringify(approved.body)}`);
    expect(approved.body.takeover.takeoverStatus).toBe("confirmed");
    expect(approved.body.takeover.historicalInitialSettlementId).toBeTruthy();
    expect(approved.body.contract.code).toBe(paperContractNo);
    expect(approved.body.version.status).toBe("effective");
    expect(approved.body.version.effectiveAt).toBeTruthy();
    expect(approved.body.version.taxFactsFrozenAt).toBeTruthy();

    // Stage 1 + Stage 3 (#458): settlement contract simple takeover freezes PaymentTermsVersion
    // without synthesizing dummy PaymentTermsStage rows, and dual-writes ContractVersion.paymentAgreementText.
    const frozenVersion = await prisma.contractVersion.findUniqueOrThrow({
      where: { id: contractVersionId },
      select: { paymentAgreementText: true }
    });
    const frozenTerms = await prisma.paymentTermsVersion.findFirstOrThrow({
      where: { contractVersionId, status: "effective" },
      select: { id: true, originalText: true }
    });
    expect(frozenTerms.originalText).toContain("按月对账结算后30日内支付85%");
    expect(frozenVersion.paymentAgreementText).toBe(frozenTerms.originalText);
    expect(
      await prisma.paymentTermsStage.count({ where: { paymentTermsVersionId: frozenTerms.id } })
    ).toBe(0);

    // 6. 验证立刻进入「合同台账」并可预览/下载已签合同扫描件
    const ledger = await api<{
      rows: Array<{ id: string; contractId: string; contractNo: string; name: string; status?: string; source?: string }>;
    }>(
      "contract_staff",
      `/contracts?limit=200`,
      "GET",
      undefined,
      { "x-contract-numeric-protocol": "2" }
    );
    expect(ledger.status).toBe(200);
    const ledgerHit = ledger.body.rows.find(item => item.contractId === contractId);
    expect(ledgerHit).toMatchObject({
      contractId,
      contractNo: paperContractNo,
      name: contractName
    });

    const detail = await api<{
      id: string;
      status: string;
      archiveFiles: Array<{ fileId: string; fileName: string }>;
    }>("contract_staff", `/contracts/${contractId}`, "GET", undefined, {
      "x-contract-numeric-protocol": "2"
    });
    expect(detail.status).toBe(200);
    expect(detail.body.archiveFiles.some(file => file.fileId === signedScanFileId)).toBe(true);

    // 通过接管工作台扫描件接口预览与下载，字节完全一致
    const scanPreview = await fetch(
      `${baseUrl}/contract-takeovers/simple/${takeoverId}/files/${signedScanFileId}`,
      { headers: { authorization: `Bearer ${actors.contract_staff.token}` } }
    );
    expect(scanPreview.status).toBe(200);
    expect(Buffer.from(await scanPreview.arrayBuffer()).equals(pdfBytes)).toBe(true);

    const scanDownload = await fetch(
      `${baseUrl}/contract-takeovers/simple/${takeoverId}/files/${signedScanFileId}?download=1`,
      { headers: { authorization: `Bearer ${actors.contract_staff.token}` } }
    );
    expect(scanDownload.status).toBe(200);
    expect(scanDownload.headers.get("content-disposition")).toContain("attachment");
    expect(Buffer.from(await scanDownload.arrayBuffer()).equals(pdfBytes)).toBe(true);

    // 若数据库已安装完整迁移的 retention binding，同时校验全局文件中心签名票据下载
    const ticketRes = await api<{ downloadUrl: string }>(
      "contract_staff",
      `/files/${signedScanFileId}/download-ticket`,
      "POST",
      { downloadReason: "核查归档已签扫描件", accessMode: "download", confirmationPassword: password }
    );
    if (ticketRes.status === 201) {
      const archiveDownload = await fetch(`${baseUrl}${ticketRes.body.downloadUrl}`);
      expect(archiveDownload.status).toBe(200);
      expect(Buffer.from(await archiveDownload.arrayBuffer()).equals(pdfBytes)).toBe(true);
    }

    // 7. 验证立刻能在「新建结算」接口（settlement-create-options）引出并带出冻结清单创建结算
    const settlementOpts = await api<
      Array<{
        contractId: string;
        contractVersionId: string | null;
        contractNo: string;
        source: string;
        canCreateSettlement: boolean;
        settlementUnavailableReason: string | null;
      }>
    >("contract_staff", `/contracts/settlement-create-options?projectId=${projectId}`);
    expect(settlementOpts.status).toBe(200);
    const matchedSettlementOpt = settlementOpts.body.find(item => item.contractId === contractId);
    expect(matchedSettlementOpt).toMatchObject({
      contractId,
      contractVersionId,
      contractNo: paperContractNo,
      source: "historical_takeover",
      canCreateSettlement: true,
      settlementUnavailableReason: null
    });

    // 拉取冻结的合同清单源行（source-lines）
    const sourceLinesRes = await api<{
      contractVersionId: string;
      rows: Array<{ id: string; itemName: string; unitPrice: string | null; taxRate: string | null }>;
    }>("contract_staff", `/settlement-workbench/contract-versions/${contractVersionId}/source-lines`);
    expect(sourceLinesRes.status).toBe(200);
    expect(sourceLinesRes.body.rows).toHaveLength(2);
    const steelRow = sourceLinesRes.body.rows.find(row => row.itemName.includes("螺纹钢"));
    expect(steelRow).toBeTruthy();

    // 预览基于该清单行的结算金额计算（5 吨 × 4000 元 = 20,000 元）
    const previewRes = await api<{ amountCents: string }>(
      "contract_staff",
      `/settlement-workbench/contract-versions/${contractVersionId}/preview`,
      "POST",
      {
        settlementLines: [
          { sourceType: "contract_bill_row", contractBillRowId: steelRow!.id, quantity: "5" }
        ]
      }
    );
    expect(previewRes.status).toBe(201);
    expect(previewRes.body.amountCents).toBe("2000000");

    // 基于该历史合同冻结清单行真正创建一笔结算单，并使其归档生效用于下一步付款
    const newSettlement = await settlements.create(
      {
        contractVersionId,
        settlementTemplateVersionId: templateVersionId,
        code: `JS-HIST-${suffix}`,
        periodLabel: "2026年01月结算",
        settlementLines: [
          { sourceType: "contract_bill_row", contractBillRowId: steelRow!.id, quantity: "5" }
        ]
      },
      actors.contract_staff.id
    );
    expect(newSettlement.id).toBeTruthy();
    expect(String(newSettlement.amountCents)).toBe("2000000");

    // 模拟该笔新建结算走完审批并归档生效（写入归档确认记录），使付款可选
    await prisma.settlement.update({
      where: { id: newSettlement.id },
      data: { status: "effective", payableAmountCents: 2000000n }
    });
    const settlementArchiveFileObj = await prisma.fileObject.create({
      data: {
        bucket: "local",
        objectKey: `e2e/settlement-archive-${suffix}.pdf`,
        originalName: `settlement-archive-${suffix}.pdf`,
        mimeType: "application/pdf",
        sizeBytes: 32,
        contentSha256: randomUUID().replace(/-/gu, "") + randomUUID().replace(/-/gu, ""),
        uploadedByUserId: actors.contract_director.id
      }
    });
    await prisma.settlementArchiveFile.create({
      data: {
        settlementId: newSettlement.id,
        fileId: settlementArchiveFileObj.id,
        uploadedByUserId: actors.contract_staff.id,
        confirmedByUserId: actors.contract_director.id,
        confirmedAt: new Date(),
        status: "confirmed"
      }
    });

    // 8. 验证立刻能在「新建付款」接口（payment-create-options）引出该历史合同及对应结算并发起付款
    const paymentOpts = await api<
      Array<{
        contractId: string;
        canCreatePayment: boolean;
        paymentUnavailableReason: string | null;
        settlements: Array<{ settlementId: string; canCreatePayment: boolean; payableAmountCents: string }>;
      }>
    >("contract_staff", `/contracts/payment-create-options?projectId=${projectId}`);
    expect(paymentOpts.status).toBe(200);
    const matchedPaymentOpt = paymentOpts.body.find(item => item.contractId === contractId);
    expect(matchedPaymentOpt).toMatchObject({
      contractId,
      canCreatePayment: true,
      paymentUnavailableReason: null
    });
    const payableSettlement = matchedPaymentOpt?.settlements.find(s => s.settlementId === newSettlement.id);
    expect(payableSettlement).toMatchObject({
      settlementId: newSettlement.id,
      canCreatePayment: true,
      payableAmountCents: "2000000"
    });

    // 真正通过 POST /payments 发起付款申请
    const paymentCreate = await api<{
      id: string;
      code: string;
      contractId: string;
      settlementId: string;
      requestedAmountCents: string;
    }>("contract_staff", "/payments", "POST", {
      sourceType: "settlement",
      settlementId: newSettlement.id,
      code: `FK-HIST-${suffix}`,
      requestedAmountCents: "1500000"
    });
    if (paymentCreate.status !== 201) {
      throw new Error(`POST /payments failed: ${paymentCreate.status} ${JSON.stringify(paymentCreate.body)}`);
    }
    expect(paymentCreate.body).toMatchObject({
      contractId,
      settlementId: newSettlement.id,
      requestedAmountCents: "1500000"
    });
  }, 60_000);

  it("支持挂靠（affiliate）历史合同经财务核对与合同部主管复核通过并写入施工企业快照", async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const created = await api<{ takeover: { id: string } }>(
      "contract_staff",
      "/contract-takeovers/simple",
      "POST",
      {
        projectId,
        form: {
          contractName: `历史挂靠材料合同-${suffix}`,
          contractNo: `HT-AFF-${suffix}`,
          contractTypeKey: "material_purchase",
          contractRelationship: "affiliate",
          partyA: { name: "挂靠施工企业甲方" },
          partyB: { name: "挂靠供应商乙方" },
          amountYuan: 24.86,
          taxRatePercent: "13",
          invoiceType: "vat_special",
          pricingMode: "fixed_unit_price",
          signDate: "2025-11-01"
        },
        historicalSettledYuan: 10
      }
    );
    expect(created.status).toBe(201);
    const takeoverId = created.body.takeover.id;

    const pdfBytes = await makeSamplePdfBytes(`AFF-${suffix}`);
    const scanForm = new FormData();
    scanForm.append("file", new Blob([pdfBytes], { type: "application/pdf" }), `aff-${suffix}.pdf`);
    const uploadRes = await fetch(`${baseUrl}/contract-takeovers/simple/${takeoverId}/files`, {
      method: "POST",
      headers: { authorization: `Bearer ${actors.contract_staff.token}` },
      body: scanForm
    });
    expect(uploadRes.status).toBe(201);

    expect((await api("contract_staff", `/contract-takeovers/simple/${takeoverId}/submit-review`, "POST")).status).toBe(201);
    expect(
      (await api("finance_staff", `/contract-takeovers/simple/${takeoverId}/cashier-submit`, "POST", {
        historicalPaidYuan: 10,
        confirmationPassword: password
      })).status
    ).toBe(201);
    expect(
      (await api("finance_director", `/contract-takeovers/simple/${takeoverId}/finance-confirm`, "POST", {
        confirmationPassword: password
      })).status
    ).toBe(201);

    const approved = await api<{ takeover: { takeoverStatus: string }; version: { status: string }; form: { partyA: { name: string } } }>(
      "contract_director",
      `/contract-takeovers/simple/${takeoverId}/approve-review`,
      "POST",
      { confirmationPassword: password }
    );
    expect(approved.status).toBe(201);
    expect(approved.body.takeover.takeoverStatus).toBe("confirmed");
    expect(approved.body.version.status).toBe("effective");
    expect(approved.body.form.partyA.name).toContain("云南建工合成施工企业-");
  }, 60_000);

  it("支持无票(none)+0%税率+4位单价(v2清单)、通用合同直付期初与超付拆分、以及启用经营账项目归档", async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();

    // A. 边界拦截校验（change_supplement / 税率>100% / 通用合同非零已结 / 重复合同号）
    expect(
      (await api("contract_staff", "/contract-takeovers/simple", "POST", {
        projectId,
        form: { contractName: `补充协议拦截-${suffix}`, contractRelationship: "in_ledger", contractTypeKey: "change_supplement" }
      })).status
    ).toBe(400);
    expect(
      (await api("contract_staff", "/contract-takeovers/simple", "POST", {
        projectId,
        form: { contractName: `超界税率拦截-${suffix}`, taxRatePercent: "120", contractTypeKey: "material_purchase" }
      })).status
    ).toBe(400);
    expect(
      (await api("contract_staff", "/contract-takeovers/simple", "POST", {
        projectId,
        form: { contractName: `直接付款合同非零已结拦截-${suffix}`, contractTypeKey: "general_direct_payment", amountYuan: 10000 },
        historicalSettledYuan: 1000
      })).status
    ).toBe(400);
    expect(
      (await api("contract_staff", "/contract-takeovers/simple", "POST", {
        projectId,
        form: {
          contractName: `对上禁止直接付款合同拦截-${suffix}`,
          contractRelationship: "upward",
          contractTypeKey: "general_direct_payment",
          amountYuan: 10000
        }
      })).status
    ).toBe(400);

    // B. 无票(none) + 0% 税率 + 4 位单价 + 结算超付 (settled=200, paid=500) + 经营账项目归档
    const opProject = await prisma.project.create({
      data: {
        code: `SIMP-OP-${suffix}`,
        name: `极简接管经营账项目-${suffix}`
      }
    });
    for (const role of ALL_ROLES) {
      await prisma.projectRosterMember.create({ data: { projectId: opProject.id, userId: actors[role].id } });
    }
    const opPartyCe = await prisma.businessParty.create({
      data: {
        name: `经营账施工企业-${suffix}`,
        normalizedName: `经营账施工企业-${suffix}`,
        unifiedSocialCreditCode: `91530100OP${suffix}1`,
        createdByUserId: actors.contract_staff.id
      }
    });
    const opPartyCeVer = await prisma.businessPartyVersion.create({
      data: {
        businessPartyId: opPartyCe.id,
        versionNo: 1,
        createdByUserId: actors.contract_staff.id,
        snapshot: { name: opPartyCe.name, unifiedSocialCreditCode: opPartyCe.unifiedSocialCreditCode }
      }
    });
    await prisma.projectAffiliateAssignment.create({
      data: {
        projectId: opProject.id,
        businessPartyId: opPartyCe.id,
        businessPartyVersionId: opPartyCeVer.id,
        affiliateNameSnapshot: opPartyCe.name,
        affiliateCreditCodeSnapshot: opPartyCe.unifiedSocialCreditCode!,
        effectiveFrom: new Date("2025-01-01T00:00:00.000Z"),
        changeReason: "E2E 经营账施工企业",
        assignedByUserId: actors.contract_staff.id
      }
    });
    const companyRow = await prisma.companyEntity.findUniqueOrThrow({ where: { id: companyEntityId } });
    const companyVer = await prisma.companyEntityVersion.findUniqueOrThrow({
      where: { companyEntityId_versionNo: { companyEntityId, versionNo: companyRow.currentVersionNo } }
    });
    await prisma.projectParticipatingCompany.create({
      data: {
        projectId: opProject.id,
        companyEntityId,
        companyEntityVersionId: companyVer.id,
        companyNameSnapshot: companyRow.name,
        companyCreditCodeSnapshot: companyRow.unifiedSocialCreditCode!,
        effectiveFrom: new Date("2025-01-01T00:00:00.000Z"),
        changeReason: "E2E 经营账参与公司",
        addedByUserId: actors.contract_staff.id
      }
    });
    await prisma.project.update({
      where: { id: opProject.id },
      data: {
        contractingMode: "external_construction_enterprise",
        operatingLedgerEffectiveDate: new Date("2025-01-01T00:00:00.000Z")
      }
    });
    const vendorParty = await prisma.businessParty.create({
      data: {
        name: `经营账受控供应商-${suffix}`,
        normalizedName: `经营账受控供应商-${suffix}`,
        unifiedSocialCreditCode: `91530100VD${suffix}1`,
        createdByUserId: actors.contract_staff.id
      }
    });
    const vendorPartyVer = await prisma.businessPartyVersion.create({
      data: {
        businessPartyId: vendorParty.id,
        versionNo: 1,
        createdByUserId: actors.contract_staff.id,
        snapshot: { name: vendorParty.name, unifiedSocialCreditCode: vendorParty.unifiedSocialCreditCode }
      }
    });

    const dupCode = `HT-OP-${suffix}`;
    const createdOp = await api<{ takeover: { id: string; contractVersionId: string } }>(
      "contract_staff",
      "/contract-takeovers/simple",
      "POST",
      {
        projectId: opProject.id,
        form: {
          contractName: `经营账无票零税合同-${suffix}`,
          contractNo: dupCode,
          contractTypeKey: "material_purchase",
          contractRelationship: "in_ledger",
          partyA: { companyId: companyEntityId, name: companyRow.name },
          partyB: { companyId: vendorParty.id, name: vendorParty.name },
          amountYuan: 1234.56,
          taxRatePercent: "0",
          invoiceType: "无票",
          signDate: "2025-06-01"
        },
        historicalSettledYuan: 200,
        notionBill: {
          columns: [
            { id: "name", name: "名称", type: "text", systemKey: "name", locked: true },
            { id: "unit", name: "单位", type: "text", systemKey: "unit", locked: true },
            { id: "quantity", name: "数量", type: "number", systemKey: "quantity", locked: true },
            { id: "taxRate", name: "税率(%)", type: "number", systemKey: "taxRate", locked: true },
            { id: "unitPriceInclTax", name: "含税单价(元)", type: "number", systemKey: "unitPriceInclTax", locked: true },
            { id: "amountInclTax", name: "含税合价(元)", type: "number", systemKey: "amountInclTax", locked: true }
          ],
          rows: [
            {
              id: "row-zero-tax",
              cells: { name: "免税砂石", unit: "吨", quantity: 100, taxRate: 0, unitPriceInclTax: 12.3456, amountInclTax: 1234.56 }
            }
          ]
        }
      }
    );
    expect(createdOp.status).toBe(201);
    const opTakeoverId = createdOp.body.takeover.id;

    // 重复 temporaryCode 应返回 400 而非 500
    expect(
      (await api("contract_staff", "/contract-takeovers/simple", "POST", {
        projectId: opProject.id,
        form: { contractName: `重复编号草稿-${suffix}`, contractNo: dupCode, contractTypeKey: "material_purchase" }
      })).status
    ).toBe(400);

    const pdfBytes = await makeSamplePdfBytes(`OP-${suffix}`);
    const scanForm = new FormData();
    scanForm.append("file", new Blob([pdfBytes], { type: "application/pdf" }), `op-${suffix}.pdf`);
    expect(
      (await fetch(`${baseUrl}/contract-takeovers/simple/${opTakeoverId}/files`, {
        method: "POST",
        headers: { authorization: `Bearer ${actors.contract_staff.token}` },
        body: scanForm
      })).status
    ).toBe(201);

    expect((await api("contract_staff", `/contract-takeovers/simple/${opTakeoverId}/submit-review`, "POST")).status).toBe(201);
    expect(
      (await api("finance_staff", `/contract-takeovers/simple/${opTakeoverId}/cashier-submit`, "POST", {
        historicalPaidYuan: 500,
        confirmationPassword: password
      })).status
    ).toBe(201);
    expect(
      (await api("finance_director", `/contract-takeovers/simple/${opTakeoverId}/finance-confirm`, "POST", {
        confirmationPassword: password
      })).status
    ).toBe(201);

    const approvedOp = await api<{ takeover: { takeoverStatus: string; historicalPaidYuan: number; historicalSettledYuan: number } }>(
      "contract_director",
      `/contract-takeovers/simple/${opTakeoverId}/approve-review`,
      "POST",
      { confirmationPassword: password }
    );
    if (approvedOp.status !== 201) {
      throw new Error(`operating ledger approveReview failed: ${approvedOp.status} ${JSON.stringify(approvedOp.body)}`);
    }
    expect(approvedOp.body.takeover).toMatchObject({
      takeoverStatus: "confirmed",
      historicalSettledYuan: 200,
      historicalPaidYuan: 500
    });

    const opTakeoverRow = await prisma.contractTakeover.findUniqueOrThrow({ where: { id: opTakeoverId } });
    expect(opTakeoverRow.historicalSettledCents).toBe(20000n);
    expect(opTakeoverRow.historicalPaidCents).toBe(20000n);
    expect(opTakeoverRow.historicalAdvancePaidCents).toBe(30000n);

    const partyB = await prisma.contractPartySnapshot.findUniqueOrThrow({
      where: {
        contractVersionId_roleKey_displayOrder: {
          contractVersionId: createdOp.body.takeover.contractVersionId,
          roleKey: "party_b",
          displayOrder: 0
        }
      }
    });
    expect(partyB.businessPartyVersionId).toBe(vendorPartyVer.id);

    const settlementEv = await prisma.contractTakeoverSettlementEvidence.findFirst({
      where: { takeoverId: opTakeoverId }
    });
    expect(settlementEv).toBeTruthy();

    const opBill = await prisma.contractBill.findFirst({
      where: { contractVersionId: createdOp.body.takeover.contractVersionId }
    });
    expect(opBill?.numericProtocolVersion).toBe(2);
    const billRow = opBill
      ? await prisma.contractBillRow.findFirst({ where: { contractBillId: opBill.id } })
      : null;
    expect(billRow?.numericProtocolVersion).toBe(2);
    expect(billRow?.taxRate?.toString()).toBe("0");
    expect(billRow?.unitPrice?.toString()).toBe("12.3456");
    expect(billRow?.pricingFactStatus).toBe("confirmed");

    // C. 直接付款合同（general_direct_payment + 0 PaymentTermsStage）直付期初与 text_agreement_v1 直付贯通
    const createdGeneric = await api<{ takeover: { id: string; contractId: string; contractVersionId: string } }>(
      "contract_staff",
      "/contract-takeovers/simple",
      "POST",
      {
        projectId,
        form: {
          contractName: `历史直接付款合同-${suffix}`,
          contractNo: `HT-GEN-${suffix}`,
          contractTypeKey: "general_direct_payment",
          contractRelationship: "in_ledger",
          partyA: { companyId: companyEntityId, name: companyRow.name },
          partyB: { name: "通用服务乙方" },
          amountYuan: 10000,
          taxRatePercent: "6",
          invoiceType: "vat_general",
          signDate: "2025-07-01",
          paymentTermsText: "按服务验收确认后 15 日内直付"
        }
      }
    );
    expect(createdGeneric.status).toBe(201);
    const genId = createdGeneric.body.takeover.id;
    const genContractId = createdGeneric.body.takeover.contractId;
    const genContractVersionId = createdGeneric.body.takeover.contractVersionId;
    const genScanForm = new FormData();
    genScanForm.append("file", new Blob([await makeSamplePdfBytes(`GEN-${suffix}`)], { type: "application/pdf" }), `gen-${suffix}.pdf`);
    expect(
      (await fetch(`${baseUrl}/contract-takeovers/simple/${genId}/files`, {
        method: "POST",
        headers: { authorization: `Bearer ${actors.contract_staff.token}` },
        body: genScanForm
      })).status
    ).toBe(201);
    expect((await api("contract_staff", `/contract-takeovers/simple/${genId}/submit-review`, "POST")).status).toBe(201);
    expect(
      (await api("finance_staff", `/contract-takeovers/simple/${genId}/cashier-submit`, "POST", {
        historicalPaidYuan: 4000,
        confirmationPassword: password
      })).status
    ).toBe(201);
    expect(
      (await api("finance_director", `/contract-takeovers/simple/${genId}/finance-confirm`, "POST", {
        confirmationPassword: password
      })).status
    ).toBe(201);
    expect((await api("contract_director", `/contract-takeovers/simple/${genId}/approve-review`, "POST", {
      confirmationPassword: password
    })).status).toBe(201);

    const genRow = await prisma.contractTakeover.findUniqueOrThrow({ where: { id: genId } });
    expect(genRow.historicalSettledCents).toBe(0n);
    expect(genRow.historicalPaidCents).toBe(400000n);
    expect(genRow.historicalAdvancePaidCents).toBe(0n);
    expect(await prisma.contractTakeoverBalanceAccount.count({ where: { takeoverId: genId } })).toBe(0);

    // Stage 1B (#458): verify contractTypeKey='general_direct_payment', 0 PaymentTermsStage rows, and all jg_guard_payment_text_agreement_v1 predicates.
    const genContract = await prisma.contract.findUniqueOrThrow({ where: { id: genContractId } });
    const genVersion = await prisma.contractVersion.findUniqueOrThrow({ where: { id: genContractVersionId } });
    const genTerms = await prisma.paymentTermsVersion.findUniqueOrThrow({ where: { id: genRow.paymentTermsVersionId } });
    expect(genContract.contractTypeKey).toBe("general_direct_payment");
    expect(genContract.voidedAt).toBeNull();
    expect(genVersion).toMatchObject({
      numericProtocolVersion: 2,
      status: "effective",
      signingSubjectType: "our_company",
      settlementMode: "direct_payment"
    });
    expect(genVersion.effectiveAt).toBeTruthy();
    expect(genVersion.settlementModeConfirmedAt).toBeTruthy();
    expect(genVersion.settlementModeConfirmedByUserId).toBeTruthy();
    expect(genVersion.paymentAgreementText).toBe("按服务验收确认后 15 日内直付");
    expect(genTerms).toMatchObject({
      status: "effective",
      originalText: "按服务验收确认后 15 日内直付"
    });
    expect(
      await prisma.paymentTermsStage.count({ where: { paymentTermsVersionId: genTerms.id } })
    ).toBe(0);

    // 付款创建选项识别为 text_agreement 直付（canApplyContractDirectPayment = true）
    const genPayOpts = await api<
      Array<{
        contractId: string;
        canCreatePayment: boolean;
        canApplyContractDirectPayment?: boolean;
        paymentUnavailableReason: string | null;
      }>
    >("contract_staff", `/contracts/payment-create-options?projectId=${projectId}`);
    expect(genPayOpts.status).toBe(200);
    expect(genPayOpts.body.find(item => item.contractId === genContractId)).toMatchObject({
      contractId: genContractId,
      canCreatePayment: true,
      canApplyContractDirectPayment: true,
      paymentUnavailableReason: null
    });

    // 合同付款预览走 text_agreement（经 PG jg_read_text_payment_agreement_v1），可用额度 = 10000 - 4000 = 6000 元
    const genPreview = await api<{
      paymentMode: string;
      availableStages: unknown[];
      textAgreement?: { paymentTermsVersionId: string; agreementText: string; fingerprint: string };
      genericContractCapacity: { contractAmountCents: string; contractOccupiedCents: string; contractRemainingCents: string };
    }>("contract_staff", `/payments/contract-application?contractVersionId=${encodeURIComponent(genContractVersionId)}`);
    expect(genPreview.status).toBe(200);
    expect(genPreview.body.paymentMode).toBe("text_agreement");
    expect(genPreview.body.availableStages).toEqual([]);
    expect(genPreview.body.textAgreement).toMatchObject({
      paymentTermsVersionId: genTerms.id,
      agreementText: "按服务验收确认后 15 日内直付"
    });
    expect(genPreview.body.genericContractCapacity).toMatchObject({
      contractAmountCents: "1000000",
      contractOccupiedCents: "400000",
      contractRemainingCents: "600000"
    });

    // 经 POST /payments 发起 text_agreement_v1 合同直接付款（3000 元 <= 6000 元），并拦截超额申请（3500 元 > 剩余 3000 元）
    const genPaymentCreate = await api<{
      id: string;
      contractId: string;
      contractDueBasis: string | null;
      paymentTermsStageId: string | null;
      settlementId: string | null;
      requestedAmountCents: string;
    }>("contract_staff", "/payments", "POST", {
      sourceType: "contract_due",
      contractVersionId: genContractVersionId,
      paymentTermsVersionId: genTerms.id,
      expectedAgreementFingerprint: genPreview.body.textAgreement!.fingerprint,
      paymentMatter: "阶段验收直付款",
      amountCalculationExplanation: "按合同总价 10000 元扣除期初已付 4000 元后本次申请 3000 元",
      code: `FK-GEN-${suffix}`,
      requestedAmountCents: "300000"
    });
    if (genPaymentCreate.status !== 201) {
      throw new Error(`text_agreement_v1 POST /payments failed: ${genPaymentCreate.status} ${JSON.stringify(genPaymentCreate.body)}`);
    }
    expect(genPaymentCreate.body).toMatchObject({
      contractId: genContractId,
      contractDueBasis: "text_agreement_v1",
      paymentTermsStageId: null,
      settlementId: null,
      requestedAmountCents: "300000"
    });

    const genOverLimit = await api("contract_staff", "/payments", "POST", {
      sourceType: "contract_due",
      contractVersionId: genContractVersionId,
      paymentTermsVersionId: genTerms.id,
      expectedAgreementFingerprint: genPreview.body.textAgreement!.fingerprint,
      paymentMatter: "超额直付拦截验证",
      amountCalculationExplanation: "验证剩余额度上限",
      code: `FK-GEN-OVER-${suffix}`,
      requestedAmountCents: "350000"
    });
    expect(genOverLimit.status).toBe(400);

    // D. 其他合同（other，需结算）支持期初已结 > 0 并生成期初结算依据 PDF；对上历史接管允许 other
    const createdOther = await api<{ takeover: { id: string; contractId: string; contractVersionId: string } }>(
      "contract_staff",
      "/contract-takeovers/simple",
      "POST",
      {
        projectId,
        form: {
          contractName: `历史其他需结算合同-${suffix}`,
          contractNo: `HT-OTH-${suffix}`,
          contractTypeKey: "other",
          contractRelationship: "in_ledger",
          partyA: { companyId: companyEntityId, name: companyRow.name },
          partyB: { name: `其他服务合作方-${suffix}` },
          amountYuan: 20000,
          taxRatePercent: "6",
          invoiceType: "vat_special",
          signDate: "2025-07-10",
          paymentTermsText: "按阶段结算审核后付款"
        },
        historicalSettledYuan: 6000
      }
    );
    expect(createdOther.status).toBe(201);
    const otherId = createdOther.body.takeover.id;
    const otherScanForm = new FormData();
    otherScanForm.append(
      "file",
      new Blob([await makeSamplePdfBytes(`OTH-${suffix}`)], { type: "application/pdf" }),
      `oth-${suffix}.pdf`
    );
    expect(
      (await fetch(`${baseUrl}/contract-takeovers/simple/${otherId}/files`, {
        method: "POST",
        headers: { authorization: `Bearer ${actors.contract_staff.token}` },
        body: otherScanForm
      })).status
    ).toBe(201);
    expect((await api("contract_staff", `/contract-takeovers/simple/${otherId}/submit-review`, "POST")).status).toBe(201);
    expect(
      (await api("finance_staff", `/contract-takeovers/simple/${otherId}/cashier-submit`, "POST", {
        historicalPaidYuan: 4000,
        confirmationPassword: password
      })).status
    ).toBe(201);
    expect(
      (await api("finance_director", `/contract-takeovers/simple/${otherId}/finance-confirm`, "POST", {
        confirmationPassword: password
      })).status
    ).toBe(201);
    expect(
      (await api("contract_director", `/contract-takeovers/simple/${otherId}/approve-review`, "POST", {
        confirmationPassword: password
      })).status
    ).toBe(201);

    const otherContract = await prisma.contract.findUniqueOrThrow({ where: { id: createdOther.body.takeover.contractId } });
    const otherVersion = await prisma.contractVersion.findUniqueOrThrow({ where: { id: createdOther.body.takeover.contractVersionId } });
    const otherTakeoverRow = await prisma.contractTakeover.findUniqueOrThrow({ where: { id: otherId } });
    expect(otherContract.contractTypeKey).toBe("other");
    expect(otherVersion.settlementMode).toBe("settlement_required");
    expect(otherTakeoverRow.historicalSettledCents).toBe(600000n);
    expect(otherTakeoverRow.historicalPaidCents).toBe(400000n);
    expect(await prisma.contractTakeoverSettlementEvidence.count({ where: { takeoverId: otherId } })).toBeGreaterThanOrEqual(1);

    const createdUpwardOther = await api<{ takeover: { id: string; contractId: string; contractVersionId: string } }>(
      "contract_staff",
      "/contract-takeovers/simple",
      "POST",
      {
        projectId,
        form: {
          contractName: `对上历史其他合同-${suffix}`,
          contractNo: `DS-OTH-${suffix}`,
          contractTypeKey: "other",
          contractRelationship: "upward",
          partyA: { name: "挂靠施工企业甲方" },
          partyB: { companyId: companyEntityId, name: companyRow.name },
          amountYuan: 50000,
          taxRatePercent: "9",
          invoiceType: "vat_special",
          signDate: "2025-07-15",
          paymentTermsText: "按对上结算回款"
        },
        historicalSettledYuan: 10000
      }
    );
    expect(createdUpwardOther.status).toBe(201);
    const upwardOtherId = createdUpwardOther.body.takeover.id;
    const upwardOtherScanForm = new FormData();
    upwardOtherScanForm.append(
      "file",
      new Blob([await makeSamplePdfBytes(`DS-OTH-${suffix}`)], { type: "application/pdf" }),
      `ds-oth-${suffix}.pdf`
    );
    expect(
      (await fetch(`${baseUrl}/contract-takeovers/simple/${upwardOtherId}/files`, {
        method: "POST",
        headers: { authorization: `Bearer ${actors.contract_staff.token}` },
        body: upwardOtherScanForm
      })).status
    ).toBe(201);
    expect((await api("contract_staff", `/contract-takeovers/simple/${upwardOtherId}/submit-review`, "POST")).status).toBe(201);
    expect(
      (await api("finance_staff", `/contract-takeovers/simple/${upwardOtherId}/cashier-submit`, "POST", {
        historicalPaidYuan: 5000,
        confirmationPassword: password
      })).status
    ).toBe(201);
    expect(
      (await api("finance_director", `/contract-takeovers/simple/${upwardOtherId}/finance-confirm`, "POST", {
        confirmationPassword: password
      })).status
    ).toBe(201);
    expect(
      (await api("contract_director", `/contract-takeovers/simple/${upwardOtherId}/approve-review`, "POST", {
        confirmationPassword: password
      })).status
    ).toBe(201);

    const upwardOtherContract = await prisma.contract.findUniqueOrThrow({
      where: { id: createdUpwardOther.body.takeover.contractId }
    });
    const upwardOtherVersion = await prisma.contractVersion.findUniqueOrThrow({
      where: { id: createdUpwardOther.body.takeover.contractVersionId }
    });
    expect(upwardOtherContract.contractTypeKey).toBe("other");
    expect(upwardOtherVersion.settlementMode).toBe("settlement_required");
  }, 60_000);

  it("新签合同与历史合同接管均原生支持专业分包合同（professional_subcontract）", async () => {
    const suffix = randomUUID().slice(0, 6);

    // 1. 新签合同工作台：创建专业分包合同草稿 -> 生成内置专业分包正文 -> 合同模板列表包含专业分包
    const draftCreate = await api<{
      contract: { id: string; contractTypeKey: string };
      version: { id: string };
      form: { contractTypeKey: string };
    }>("contract_staff", "/contract-drafts/simple", "POST", {
      projectId,
      form: {
        contractName: `屋面防水专业分包合同-${suffix}`,
        contractTypeKey: "professional_subcontract",
        contractRelationship: "in_ledger",
        partyB: { name: `云南防水专业分包公司-${suffix}` },
        amountYuan: 25000,
        taxRatePercent: "9",
        invoiceType: "增值税专用发票",
        paymentTermsText: "按专业分包进度验收结算付款"
      }
    });
    expect(draftCreate.status).toBe(201);
    expect(draftCreate.body.contract.contractTypeKey).toBe("professional_subcontract");
    expect(draftCreate.body.form.contractTypeKey).toBe("professional_subcontract");

    const draftVersionId = draftCreate.body.version.id;
    const draftVersion = await prisma.contractVersion.findUniqueOrThrow({ where: { id: draftVersionId } });
    expect(draftVersion.settlementMode).toBe("settlement_required");

    const generated = await api<{
      document: { templateKey: string; title: string; html: string };
    }>("contract_staff", `/contract-drafts/${draftVersionId}/rich-body/generate`, "POST", {
      expectedRevision: 0
    });
    expect(generated.status).toBe(201);
    expect(generated.body.document.templateKey).toBe("professional_subcontract");
    expect(generated.body.document.html).toContain("专业分包资质");

    const templates = await api<Array<{ key: string; builtInTitle: string }>>(
      "contract_director",
      "/contract-rich-templates"
    );
    expect(templates.status).toBe(200);
    expect(templates.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "professional_subcontract", builtInTitle: "专业分包合同" })
      ])
    );

    // 2. 历史合同接管：创建专业分包接管（含中文与全角括号合同编号）-> 上传扫描件 -> 推财务确认期初（含历史已结）-> 主管归档生效
    const proContractNo = `YNTT1（新运粮河分洪）-2025(分)-${suffix}`;
    const proCreate = await api<{
      takeover: { id: string };
      contract: { id: string; contractTypeKey: string };
      version: { id: string };
      form: { contractTypeKey: string };
    }>("contract_staff", "/contract-takeovers/simple", "POST", {
      projectId,
      form: {
        contractName: `历史幕墙专业分包合同-${suffix}`,
        contractNo: proContractNo,
        contractTypeKey: "professional_subcontract",
        contractRelationship: "in_ledger",
        partyB: { name: `云南幕墙专业分包公司-${suffix}` },
        amountYuan: 80000,
        taxRatePercent: "9",
        invoiceType: "增值税专用发票",
        paymentTermsText: "按幕墙工程进度验收结算付款"
      },
      historicalSettledYuan: 30000
    });
    expect(proCreate.status).toBe(201);
    expect(proCreate.body.contract.contractTypeKey).toBe("professional_subcontract");
    expect(proCreate.body.form.contractTypeKey).toBe("professional_subcontract");

    const proId = proCreate.body.takeover.id;
    const proContractId = proCreate.body.contract.id;
    const proVersionId = proCreate.body.version.id;

    const proScanForm = new FormData();
    proScanForm.append("file", new Blob([await makeSamplePdfBytes(`PRO-${suffix}`)], { type: "application/pdf" }), `pro-${suffix}.pdf`);
    expect(
      (await fetch(`${baseUrl}/contract-takeovers/simple/${proId}/files`, {
        method: "POST",
        headers: { authorization: `Bearer ${actors.contract_staff.token}` },
        body: proScanForm
      })).status
    ).toBe(201);
    expect((await api("contract_staff", `/contract-takeovers/simple/${proId}/submit-review`, "POST")).status).toBe(201);
    expect(
      (await api("finance_staff", `/contract-takeovers/simple/${proId}/cashier-submit`, "POST", {
        historicalPaidYuan: 20000,
        confirmationPassword: password
      })).status
    ).toBe(201);
    expect(
      (await api("finance_director", `/contract-takeovers/simple/${proId}/finance-confirm`, "POST", {
        confirmationPassword: password
      })).status
    ).toBe(201);
    expect((await api("contract_director", `/contract-takeovers/simple/${proId}/approve-review`, "POST", {
      confirmationPassword: password
    })).status).toBe(201);

    const proContract = await prisma.contract.findUniqueOrThrow({ where: { id: proContractId } });
    const proVersion = await prisma.contractVersion.findUniqueOrThrow({ where: { id: proVersionId } });
    const proTakeover = await prisma.contractTakeover.findUniqueOrThrow({ where: { id: proId } });
    const proEvidence = await prisma.contractTakeoverSettlementEvidence.findFirst({ where: { takeoverId: proId } });
    expect(proContract.code).toBe(proContractNo);
    expect(proContract.contractTypeKey).toBe("professional_subcontract");
    expect(proVersion).toMatchObject({ status: "effective", settlementMode: "settlement_required" });
    expect(proTakeover.historicalSettledCents).toBe(3_000_000n);
    expect(proTakeover.historicalPaidCents).toBe(2_000_000n);
    expect(proTakeover.historicalInitialSettlementId).toBeTruthy();
    expect(proEvidence).toBeTruthy();

    const settleOpts = await api<Array<{ contractId: string; canCreateSettlement: boolean; settlementUnavailableReason: string | null }>>(
      "contract_staff",
      `/contracts/settlement-create-options?projectId=${projectId}`
    );
    expect(settleOpts.status).toBe(200);
    expect(settleOpts.body.find(item => item.contractId === proContractId)).toMatchObject({
      contractId: proContractId,
      canCreateSettlement: true,
      settlementUnavailableReason: null
    });
  }, 60_000);

  it("#626: 对上历史合同接管全链路（专员读取签约主体 -> 建单传件 -> 财务核对历史已结/已收 -> 主管复核归档 -> 台账/经营隔离/付款与合作单位拦截）", async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();

    // 1. 合同专员可安全读取项目施工企业与我方参与公司（无需项目经营总览权限）
    const partiesRes = await api<{
      projectId: string;
      constructionEnterprise: { name: string } | null;
      participatingCompanies: Array<{ companyEntityId: string; companyName: string }>;
    }>("contract_staff", `/contract-takeovers/simple/project-parties?projectId=${projectId}`);
    expect(partiesRes.status).toBe(200);
    expect(partiesRes.body.constructionEnterprise?.name).toContain("云南建工合成施工企业-");
    expect(partiesRes.body.participatingCompanies.length).toBeGreaterThanOrEqual(1);
    const targetCompany = partiesRes.body.participatingCompanies[0];

    const partyCountBefore = await prisma.businessParty.count({
      where: { normalizedName: targetCompany.companyName }
    });

    // 2. 合同专员新建对上历史合同接管草稿（不填手写编号，验证归档自动分配 DS-YYYY-NNN）
    const created = await api<{
      takeover: { id: string; takeoverStatus: string };
      contract: { id: string };
      version: { id: string };
      form: { contractRelationship: string; partyA: { name: string }; partyB: { name: string } };
    }>("contract_staff", "/contract-takeovers/simple", "POST", {
      projectId,
      form: {
        contractName: `对上历史专业分包合同-${suffix}`,
        contractTypeKey: "professional_subcontract",
        contractRelationship: "upward",
        partyB: { name: targetCompany.companyName, companyId: targetCompany.companyEntityId },
        amountYuan: 200000,
        taxRatePercent: "9",
        invoiceType: "增值税专用发票",
        paymentTermsText: "按对上工程进度结算收款"
      },
      historicalSettledYuan: 80000
    });
    expect(created.status).toBe(201);
    expect(created.body.form.contractRelationship).toBe("upward");
    expect(created.body.form.partyA.name).toContain("云南建工合成施工企业-");
    expect(created.body.form.partyB.name).toBe(targetCompany.companyName);

    const takeoverId = created.body.takeover.id;
    const contractId = created.body.contract.id;
    const versionId = created.body.version.id;

    // 3. 上传扫描件 -> 推财务核对 -> 财务确认历史已结 80000 / 历史已收 90000（含 10000 超收）
    const scanForm = new FormData();
    scanForm.append("file", new Blob([await makeSamplePdfBytes(`UPWARD-${suffix}`)], { type: "application/pdf" }), `upward-${suffix}.pdf`);
    expect(
      (await fetch(`${baseUrl}/contract-takeovers/simple/${takeoverId}/files`, {
        method: "POST",
        headers: { authorization: `Bearer ${actors.contract_staff.token}` },
        body: scanForm
      })).status
    ).toBe(201);
    expect((await api("contract_staff", `/contract-takeovers/simple/${takeoverId}/submit-review`, "POST")).status).toBe(201);
    expect(
      (await api("finance_staff", `/contract-takeovers/simple/${takeoverId}/cashier-submit`, "POST", {
        historicalPaidYuan: 90000,
        confirmationPassword: password
      })).status
    ).toBe(201);
    expect(
      (await api("finance_director", `/contract-takeovers/simple/${takeoverId}/finance-confirm`, "POST", {
        confirmationPassword: password
      })).status
    ).toBe(201);

    // 4. 合同部主管复核通过并归档
    const approved = await api<{
      takeover: { takeoverStatus: string; historicalSettledYuan: number; historicalPaidYuan: number };
      contract: { code: string; counterparty: string };
      version: { status: string };
    }>("contract_director", `/contract-takeovers/simple/${takeoverId}/approve-review`, "POST", {
      confirmationPassword: password
    });
    expect(approved.status).toBe(201);
    expect(approved.body.takeover.takeoverStatus).toBe("confirmed");
    expect(approved.body.takeover.historicalSettledYuan).toBe(80000);
    expect(approved.body.takeover.historicalPaidYuan).toBe(90000);
    expect(approved.body.contract.code).toMatch(/^DS-\d{4}-\d{3,}$/);
    expect(approved.body.contract.counterparty).toBe(targetCompany.companyName);
    expect(approved.body.version.status).toBe("effective");

    // 5. 校验落库隔离红线（#682 方案 A 零迁移）：signingSubjectType='our_company' + 4 项 affiliate* 为 null
    //    + draftData 冻结 historicalTakeover/relationship='upward'/historicalUpwardAuthority，
    //    无下游合作单位新增、无下游历史预付余额账户
    const persistedVersion = await prisma.contractVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(persistedVersion.signingSubjectType).toBe("our_company");
    expect(persistedVersion.affiliateAssignmentId).toBeNull();
    expect(persistedVersion.affiliateBusinessPartyVersionId).toBeNull();
    expect(persistedVersion.affiliateNameSnapshot).toBeNull();
    expect(persistedVersion.affiliateCreditCodeSnapshot).toBeNull();
    expect(persistedVersion.companyEntityIdSnapshot).toBe(targetCompany.companyEntityId);
    expect(persistedVersion.companyEntityVersionId).toBeTruthy();
    expect(persistedVersion.draftData).toMatchObject({
      historicalTakeover: true,
      relationship: "upward",
      historicalUpwardAuthority: {
        companyEntityId: targetCompany.companyEntityId,
        companyName: targetCompany.companyName
      }
    });

    const partyCountAfter = await prisma.businessParty.count({
      where: { normalizedName: targetCompany.companyName }
    });
    expect(partyCountAfter).toBe(partyCountBefore);

    const balanceAccounts = await prisma.contractTakeoverBalanceAccount.findMany({ where: { takeoverId } });
    expect(balanceAccounts).toHaveLength(0);

    // 6. 校验合同分类台账归入 upward（历史接管，甲方=施工企业、乙方=我方公司、不计下游成本）
    const ledgerRes = await api<{
      rows: Array<{
        id: string;
        relationship: string;
        sourceMode?: string;
        reference: string;
        signingParty: string;
        counterparty: string;
        accountingEffect: string;
      }>;
    }>("contract_director", `/contract-relationship-ledger?section=contracts&projectId=${projectId}`);
    expect(ledgerRes.status).toBe(200);
    const upwardRow = ledgerRes.body.rows.find(row => row.id === versionId);
    expect(upwardRow).toMatchObject({
      id: versionId,
      relationship: "upward",
      sourceMode: "legacy_takeover",
      reference: approved.body.contract.code,
      counterparty: targetCompany.companyName,
      accountingEffect: "对上往来依据；不并入下游合同额及项目成本"
    });
    expect(upwardRow?.signingParty).toContain("云南建工合成施工企业-");

    // 7. 校验付款工作台选项标记不可付款，且后端直接拦截对外付款申请
    const payOpts = await api<Array<{ contractId: string; canCreatePayment: boolean; paymentUnavailableReason: string | null }>>(
      "contract_staff",
      `/contracts/payment-create-options?projectId=${projectId}`
    );
    expect(payOpts.status).toBe(200);
    const upwardPayOpt = payOpts.body.find(item => item.contractId === contractId);
    expect(upwardPayOpt?.canCreatePayment).toBe(false);
    expect(upwardPayOpt?.paymentUnavailableReason).toContain("对上合同");

    const takeoverRecord = await prisma.contractTakeover.findUniqueOrThrow({ where: { id: takeoverId } });
    expect(takeoverRecord.historicalInitialSettlementId).toBeTruthy();
    const blockedPayment = await api<{ message: string }>("contract_staff", "/payments", "POST", {
      sourceType: "settlement",
      settlementId: takeoverRecord.historicalInitialSettlementId,
      code: `FK-UPWARD-BLOCK-${suffix}`,
      requestedAmountCents: "100000"
    });
    expect(blockedPayment.status).toBe(400);
    expect(String(blockedPayment.body.message)).toContain("对上合同不产生对外付款申请");

    // 8. 在已启用经营账项目上验证对上历史接管的经营事实落账：零 confirmed_cost / 零 payable_increase，仅形成内部应收
    const opProject = await prisma.project.create({
      data: {
        code: `SIMP-UP-OP-${suffix}`,
        name: `对上接管经营账项目-${suffix}`
      }
    });
    for (const role of ALL_ROLES) {
      await prisma.projectRosterMember.create({ data: { projectId: opProject.id, userId: actors[role].id } });
    }
    const opCeParty = await prisma.businessParty.create({
      data: {
        name: `对上经营账施工企业-${suffix}`,
        normalizedName: `对上经营账施工企业-${suffix}`,
        unifiedSocialCreditCode: `91530100UP${suffix}1`,
        createdByUserId: actors.contract_staff.id
      }
    });
    const opCeVer = await prisma.businessPartyVersion.create({
      data: {
        businessPartyId: opCeParty.id,
        versionNo: 1,
        createdByUserId: actors.contract_staff.id,
        snapshot: { name: opCeParty.name, unifiedSocialCreditCode: opCeParty.unifiedSocialCreditCode }
      }
    });
    await prisma.projectAffiliateAssignment.create({
      data: {
        projectId: opProject.id,
        businessPartyId: opCeParty.id,
        businessPartyVersionId: opCeVer.id,
        affiliateNameSnapshot: opCeParty.name,
        affiliateCreditCodeSnapshot: opCeParty.unifiedSocialCreditCode,
        effectiveFrom: new Date("2026-01-01T00:00:00Z"),
        changeReason: "E2E 对上经营账施工企业",
        assignedByUserId: actors.contract_director.id
      }
    });
    const opCompany = await prisma.companyEntity.findUniqueOrThrow({ where: { id: targetCompany.companyEntityId } });
    const opCompanyVer = await prisma.companyEntityVersion.findUniqueOrThrow({
      where: { companyEntityId_versionNo: { companyEntityId: opCompany.id, versionNo: opCompany.currentVersionNo } }
    });
    await prisma.projectParticipatingCompany.create({
      data: {
        projectId: opProject.id,
        companyEntityId: opCompany.id,
        companyEntityVersionId: opCompanyVer.id,
        companyNameSnapshot: opCompanyVer.name,
        companyCreditCodeSnapshot: opCompanyVer.unifiedSocialCreditCode,
        effectiveFrom: new Date("2026-01-01T00:00:00Z"),
        changeReason: "E2E 对上经营账参与公司",
        addedByUserId: actors.contract_director.id
      }
    });
    await prisma.project.update({
      where: { id: opProject.id },
      data: {
        contractingMode: "external_construction_enterprise",
        operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00Z")
      }
    });

    const opCreate = await api<{ takeover: { id: string }; version: { id: string } }>(
      "contract_staff",
      "/contract-takeovers/simple",
      "POST",
      {
        projectId: opProject.id,
        form: {
          contractName: `对上经营账历史合同-${suffix}`,
          contractTypeKey: "professional_subcontract",
          contractRelationship: "upward",
          signDate: "2024-06-01",
          partyB: { name: opCompanyVer.name, companyId: opCompany.id },
          amountYuan: 300000,
          taxRatePercent: "9",
          invoiceType: "增值税专用发票"
        },
        historicalSettledYuan: 100000
      }
    );
    expect(opCreate.status).toBe(201);
    const opTakeoverId = opCreate.body.takeover.id;
    const opVersionId = opCreate.body.version.id;
    const opScanForm = new FormData();
    opScanForm.append("file", new Blob([await makeSamplePdfBytes(`UP-OP-${suffix}`)], { type: "application/pdf" }), `up-op-${suffix}.pdf`);
    expect(
      (await fetch(`${baseUrl}/contract-takeovers/simple/${opTakeoverId}/files`, {
        method: "POST",
        headers: { authorization: `Bearer ${actors.contract_staff.token}` },
        body: opScanForm
      })).status
    ).toBe(201);
    expect((await api("contract_staff", `/contract-takeovers/simple/${opTakeoverId}/submit-review`, "POST")).status).toBe(201);
    expect(
      (await api("finance_staff", `/contract-takeovers/simple/${opTakeoverId}/cashier-submit`, "POST", {
        historicalPaidYuan: 100000,
        confirmationPassword: password
      })).status
    ).toBe(201);
    expect(
      (await api("finance_director", `/contract-takeovers/simple/${opTakeoverId}/finance-confirm`, "POST", {
        confirmationPassword: password
      })).status
    ).toBe(201);
    const opApproved = await api("contract_director", `/contract-takeovers/simple/${opTakeoverId}/approve-review`, "POST", {
      confirmationPassword: password
    });
    expect(opApproved.status).toBe(201);

    const opTakeoverRow = await prisma.contractTakeover.findUniqueOrThrow({ where: { id: opTakeoverId } });
    const opFacts = await prisma.operatingFact.findMany({
      where: {
        projectId: opProject.id,
        sourceBusinessId: { in: [opVersionId, opTakeoverRow.historicalInitialSettlementId!] }
      },
      include: { impacts: true }
    });
    expect(opFacts).toHaveLength(2);
    const allImpactKinds = opFacts.flatMap(f => f.impacts.map(i => i.impactKind));
    expect(allImpactKinds).not.toContain("confirmed_cost");
    expect(allImpactKinds).not.toContain("payable_increase");
    expect(allImpactKinds).toContain("contract_commitment_reference");
    expect(allImpactKinds).toContain("receivable_increase");
    const receivableImpact = opFacts.flatMap(f => f.impacts).find(i => i.impactKind === "receivable_increase");
    expect(receivableImpact?.impactSnapshot).toMatchObject({
      relationship: "upward",
      projectConsolidation: "exclude_internal"
    });
  }, 60_000);

  it("supports uncapped historical contract takeover without 0-yuan total, allows settlement, and enforces fixed advance limit (#627)", async () => {
    const suffix = randomUUID().slice(0, 8);
    // 1. 无固定总价（未设固定预付款上限）表内历史接管，仅填单价不填数量
    const createNoCap = await api<{
      takeover: { id: string; contractId: string; contractVersionId: string };
      form: { amountNature?: string; amountYuan: number | null };
      readiness: { hasCoreFields: boolean };
    }>("contract_staff", "/contract-takeovers/simple", "POST", {
      projectId,
      form: {
        contractName: `无固定总价材料框架接管-${suffix}`,
        contractTypeKey: "material_purchase",
        contractRelationship: "in_ledger",
        amountNature: "uncapped",
        amountYuan: null,
        partyA: { companyId: companyEntityId, name: "云南建工合成签约主体" },
        partyB: { name: `无总价供应商-${suffix}` },
        taxRatePercent: "13",
        invoiceType: "增值税专用发票",
        paymentTermsText: "按月对账据实结算"
      },
      notionBill: {
        version: 1,
        columns: [],
        rows: [
          {
            id: "unit-row-1",
            cells: { name: "商品混凝土 C30", unit: "m³", unitPrice: 380, taxRate: 13 }
          }
        ]
      }
    });
    expect(createNoCap.status).toBe(201);
    expect(createNoCap.body.form.amountNature).toBe("uncapped");
    expect(createNoCap.body.form.amountYuan).toBeNull();
    expect(createNoCap.body.readiness.hasCoreFields).toBe(true);

    const noCapId = createNoCap.body.takeover.id;
    const noCapContractId = createNoCap.body.takeover.contractId;
    const noCapVersionId = createNoCap.body.takeover.contractVersionId;

    const scanForm1 = new FormData();
    scanForm1.append("file", new Blob([await makeSamplePdfBytes(`OPEN1-${suffix}`)], { type: "application/pdf" }), `open1-${suffix}.pdf`);
    expect(
      (await fetch(`${baseUrl}/contract-takeovers/simple/${noCapId}/files`, {
        method: "POST",
        headers: { authorization: `Bearer ${actors.contract_staff.token}` },
        body: scanForm1
      })).status
    ).toBe(201);
    expect((await api("contract_staff", `/contract-takeovers/simple/${noCapId}/submit-review`, "POST")).status).toBe(201);
    expect(
      (await api("finance_staff", `/contract-takeovers/simple/${noCapId}/cashier-submit`, "POST", {
        historicalPaidYuan: 0,
        confirmationPassword: password
      })).status
    ).toBe(201);
    expect(
      (await api("finance_director", `/contract-takeovers/simple/${noCapId}/finance-confirm`, "POST", {
        confirmationPassword: password
      })).status
    ).toBe(201);
    const approvedNoCap = await api("contract_director", `/contract-takeovers/simple/${noCapId}/approve-review`, "POST", {
      confirmationPassword: password
    });
    expect(approvedNoCap.status).toBe(201);

    const noCapVersion = await prisma.contractVersion.findUniqueOrThrow({ where: { id: noCapVersionId } });
    expect(noCapVersion.status).toBe("effective");
    expect(noCapVersion.amountLimitType).toBe("unlimited");
    expect(noCapVersion.amountYuan).toBeNull();

    // 列表接口返回无固定总价且不伪造 0
    const listRes = await api<Array<{ takeoverId: string; amountNature?: string; amountYuan: number | null }>>(
      "contract_staff",
      `/contract-takeovers/simple?projectId=${encodeURIComponent(projectId)}`
    );
    expect(listRes.status).toBe(200);
    const listRow = listRes.body.find(item => item.takeoverId === noCapId);
    expect(listRow).toMatchObject({ amountNature: "uncapped", amountYuan: null });

    // 未填固定预付款上限的无固定总价合同严禁发起合同预付款
    const blockedAdv = await api<{ message?: string }>("contract_staff", "/payments", "POST", {
      sourceType: "contract_advance",
      contractVersionId: noCapVersionId,
      code: `FK-OPEN-BLK-${suffix}`,
      requestedAmountCents: "1000000",
      paymentMatter: "无上限敞口合同预付款拦截验证",
      amountCalculationExplanation: "验证未约定固定预付款上限必须拦截"
    });
    expect(blockedAdv.status).toBe(400);
    expect(blockedAdv.body.message).toContain("无固定总价合同未约定固定预付款上限");

    // 合同台账详情统一展示「无固定总价」
    const detailRes = await api<{ baseInfo: Array<{ label: string; value: string }> }>(
      "contract_staff",
      `/contracts/${noCapContractId}`
    );
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.baseInfo.find(item => item.label === "合同金额")?.value).toBe("无固定总价");

    // 2. 约定了固定预付款上限（50,000 元）的无固定总价合同：允许上限内预付，超限拦截
    const createWithCap = await api<{
      takeover: { id: string; contractVersionId: string };
    }>("contract_staff", "/contract-takeovers/simple", "POST", {
      projectId,
      form: {
        contractName: `无固定总价含预付上限接管-${suffix}`,
        contractTypeKey: "material_purchase",
        contractRelationship: "in_ledger",
        amountNature: "uncapped",
        amountYuan: null,
        advanceLimitYuan: 50000,
        partyA: { companyId: companyEntityId, name: "云南建工合成签约主体" },
        partyB: { name: `含上限供应商-${suffix}` },
        taxRatePercent: "13",
        invoiceType: "增值税专用发票",
        paymentTermsText: "最高预付5万元，按月结算抵扣"
      }
    });
    expect(createWithCap.status).toBe(201);
    const capId = createWithCap.body.takeover.id;
    const capVersionId = createWithCap.body.takeover.contractVersionId;

    const scanForm2 = new FormData();
    scanForm2.append("file", new Blob([await makeSamplePdfBytes(`OPEN2-${suffix}`)], { type: "application/pdf" }), `open2-${suffix}.pdf`);
    expect(
      (await fetch(`${baseUrl}/contract-takeovers/simple/${capId}/files`, {
        method: "POST",
        headers: { authorization: `Bearer ${actors.contract_staff.token}` },
        body: scanForm2
      })).status
    ).toBe(201);
    expect((await api("contract_staff", `/contract-takeovers/simple/${capId}/submit-review`, "POST")).status).toBe(201);
    expect(
      (await api("finance_staff", `/contract-takeovers/simple/${capId}/cashier-submit`, "POST", {
        historicalPaidYuan: 0,
        confirmationPassword: password
      })).status
    ).toBe(201);
    expect(
      (await api("finance_director", `/contract-takeovers/simple/${capId}/finance-confirm`, "POST", {
        confirmationPassword: password
      })).status
    ).toBe(201);
    expect((await api("contract_director", `/contract-takeovers/simple/${capId}/approve-review`, "POST", {
      confirmationPassword: password
    })).status).toBe(201);

    // 超过固定上限 50,000 元 -> 拒绝
    const overCapAdv = await api<{ message?: string }>("contract_staff", "/payments", "POST", {
      sourceType: "contract_advance",
      contractVersionId: capVersionId,
      code: `FK-OPEN-OVER-${suffix}`,
      requestedAmountCents: "5000100",
      paymentMatter: "超固定预付款上限验证",
      amountCalculationExplanation: "验证超过 50,000 元必须拦截"
    });
    expect(overCapAdv.status).toBe(400);
    expect(overCapAdv.body.message).toContain("50,000.00");

    // 固定上限内 30,000 元 -> 允许提交审批
    const okCapAdv = await api<{ id: string }>("contract_staff", "/payments", "POST", {
      sourceType: "contract_advance",
      contractVersionId: capVersionId,
      code: `FK-OPEN-OK-${suffix}`,
      requestedAmountCents: "3000000",
      paymentMatter: "固定预付款上限内预付",
      amountCalculationExplanation: "约定预付上限 5 万元内首笔预付 3 万元"
    });
    expect(okCapAdv.status).toBe(201);

    // #628 权限隔离验证：contract_staff 可正常读取表外补录台账，但仍严密拦截项目经营总览（盈亏/资金）
    const staffAffiliateFacts = await api("contract_staff", `/projects/${projectId}/affiliate-business-facts`);
    expect(staffAffiliateFacts.status).toBe(200);
    const staffOverviewBlocked = await api("contract_staff", `/projects/${projectId}/operating-funds-overview`);
    expect(staffOverviewBlocked.status).toBe(403);

    // #629 全口径合同总台账筛选与 Excel 导出验证（含来源筛选、关键词、无固定总价导出与审计日志）
    const filteredLedger = await api<{
      rows: Array<{ reference: string; relationship: string; sourceMode?: string; amountCents: string | null }>;
      totals: Array<{ relationship: string; count: number; unknownAmountCount: number }>;
    }>(
      "contract_staff",
      `/contract-relationship-ledger?section=contracts&projectId=${encodeURIComponent(projectId)}&sourceMode=legacy_takeover&keyword=${encodeURIComponent(`无固定总价材料框架接管-${suffix}`)}`
    );
    expect(filteredLedger.status).toBe(200);
    expect(filteredLedger.body.rows).toHaveLength(1);
    expect(filteredLedger.body.rows[0]).toMatchObject({
      relationship: "inside",
      sourceMode: "legacy_takeover",
      amountCents: null
    });
    expect(filteredLedger.body.totals.find(t => t.relationship === "inside")?.unknownAmountCount).toBe(1);

    const exportFullRes = await fetch(
      `${baseUrl}/contract-relationship-ledger/export?section=contracts&projectId=${encodeURIComponent(projectId)}&sourceMode=legacy_takeover&keyword=${encodeURIComponent(`无固定总价材料框架接管-${suffix}`)}`,
      { headers: { authorization: `Bearer ${actors.contract_staff.token}` } }
    );
    expect(exportFullRes.status).toBe(200);
    const exportBytes = Buffer.from(await exportFullRes.arrayBuffer());
    expect(exportBytes.length).toBeGreaterThan(500);
    const exportAudit = await prisma.auditLog.findFirst({
      where: {
        actorUserId: actors.contract_staff.id,
        action: "contract.relationship_ledger.export"
      },
      orderBy: { createdAt: "desc" }
    });
    expect(exportAudit).not.toBeNull();
  }, 60_000);
});
