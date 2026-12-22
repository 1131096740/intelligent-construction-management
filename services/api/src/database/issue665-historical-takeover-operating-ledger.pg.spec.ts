import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { Test, type TestingModule } from "@nestjs/testing";
import { Prisma } from "@prisma/client";
import { hash } from "bcryptjs";
import { PDFDocument } from "pdf-lib";

import { AppModule } from "../app.module";
import { ApprovalSmsService } from "../approval/approval-sms.service";
import { AuditService } from "../audit/audit.service";
import { ContractSimpleTakeoverService } from "../contract-takeover/contract-simple-takeover.service";
import {
  CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
  simpleTakeoverOpeningPaidSourceBusinessId
} from "../contract-takeover/contract-takeover-operating-source.adapter";
import { OperatingLedgerService } from "../operating-ledger/operating-ledger.service";
import { OperatingSourceAdapterRegistry } from "../operating-ledger/operating-source-adapter";
import { OperatingSourceReplayService } from "../operating-ledger/operating-source-replay.service";
import { OperatingProjectionService } from "../operating-projection/operating-projection.service";
import { PaymentRequestService } from "../payment/payment-request.service";
import { ProjectOperatingProfileService } from "../project/project-operating-profile.service";
import { ProjectService } from "../project/project.service";
import { runHistoricalTakeoverOperatingBackfill } from "../scripts/backfill-historical-takeover-operating-ledger";
import { PrismaService } from "./prisma.service";

const LIVE_PG16_ENABLED = process.env.ISSUE665_OPERATING_LEDGER_PG16_RUN === "1";

export function assertIsolatedIssue665DatabaseUrl(value: string | undefined): string {
  if (!value || process.env.NODE_ENV === "production") {
    throw new Error("Issue #665 PG16 验收测试禁止在生产环境运行且必须配置本机隔离数据库");
  }
  const url = new URL(value);
  if (
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    !["127.0.0.1", "localhost", "::1"].includes(url.hostname)
  ) {
    throw new Error("Issue #665 PG16 验收测试只允许连接本机回环地址的隔离数据库");
  }
  return url.toString();
}

describe("issue #665 PG16 database target guard", () => {
  it("rejects non-local or missing database URLs", () => {
    expect(() => assertIsolatedIssue665DatabaseUrl(undefined)).toThrow(
      "必须配置本机隔离数据库"
    );
    expect(() =>
      assertIsolatedIssue665DatabaseUrl("postgresql://user:pass@prod.example.com/jiangkong")
    ).toThrow("只允许连接本机回环地址的隔离数据库");
    expect(
      assertIsolatedIssue665DatabaseUrl("postgresql://jiangkong:secret@127.0.0.1:55432/test_db")
    ).toContain("127.0.0.1:55432");
  });
});

const describePg = LIVE_PG16_ENABLED ? describe : describe.skip;

describePg(
  "Issue #665 历史合同接管经营账全链路与受控回填（真实 PostgreSQL 16 + 数据库触发器）",
  () => {
    jest.setTimeout(120_000);

    let moduleRef: TestingModule;
    let prisma: PrismaService;
    let projectService: ProjectService;
    let profileService: ProjectOperatingProfileService;
    let simpleTakeoverService: ContractSimpleTakeoverService;
    let operatingLedger: OperatingLedgerService;
    let registry: OperatingSourceAdapterRegistry;
    let replayService: OperatingSourceReplayService;
    let projectionService: OperatingProjectionService;
    let paymentRequestService: PaymentRequestService;
    let auditService: AuditService;
    const smsCalls: Array<{ phone: string; businessLabel?: string; nodeName?: string }> = [];

    const suffix = randomUUID().slice(0, 8);
    const confirmationPassword = `Issue665-${suffix}-Pass!`;
    let contractStaffId: string;
    let contractDirectorId: string;
    let financeDirectorId: string;
    let financeStaffId: string;
    let financeStaffPhone: string;
    let comprehensiveDirectorId: string;
    let employeeApplicantId: string;
    let constructionEnterpriseId: string;
    let constructionEnterpriseVersionId: string;
    let constructionEnterpriseName: string;
    let companyEntityId: string;
    let companyEntityVersionId: string;
    let companyEntityName: string;
    let companyCreditCode: string;

    async function makeSamplePdfBuffer(label: string): Promise<Buffer> {
      const pdf = await PDFDocument.create();
      pdf.addPage().drawText(`Issue 665 E2E Signed Contract ${label}`);
      return Buffer.from(await pdf.save());
    }

    async function ensurePosition(key: string, name: string): Promise<string> {
      const row = await prisma.position.upsert({
        where: { key },
        create: { key, name },
        update: {}
      });
      return row.id;
    }

    async function grantProjectRoles(projectId: string) {
      const financeDirectorPosId = await ensurePosition("finance_director", "财务主管");
      const financeStaffPosId = await ensurePosition("finance_staff", "出纳");
      const contractStaffPosId = await ensurePosition("contract_staff", "合同经办");
      const contractDirectorPosId = await ensurePosition("contract_director", "合同主管");

      await prisma.userPosition.createMany({
        data: [
          { userId: financeDirectorId, positionId: financeDirectorPosId, projectId },
          { userId: financeStaffId, positionId: financeStaffPosId, projectId },
          { userId: contractStaffId, positionId: contractStaffPosId, projectId },
          { userId: contractDirectorId, positionId: contractDirectorPosId, projectId }
        ],
        skipDuplicates: true
      });
      await prisma.projectMember.createMany({
        data: [
          { projectId, userId: financeDirectorId, positionKey: "finance_director" },
          { projectId, userId: financeStaffId, positionKey: "finance_staff" },
          { projectId, userId: contractStaffId, positionKey: "contract_staff" },
          { projectId, userId: contractDirectorId, positionKey: "contract_director" }
        ],
        skipDuplicates: true
      });
      await prisma.projectRosterMember.createMany({
        data: [
          { projectId, userId: financeDirectorId },
          { projectId, userId: financeStaffId },
          { projectId, userId: contractStaffId },
          { projectId, userId: contractDirectorId },
          { projectId, userId: employeeApplicantId }
        ],
        skipDuplicates: true
      });
    }

    async function createAutoActivatedProject(tag: string, effectiveFrom = "2026-10-16") {
      const code = `XM-665-${tag}-${randomUUID().slice(0, 5).toUpperCase()}`;
      const project = await prisma.project.create({
        data: { code, name: `Issue665验收项目-${tag}`, isActive: true }
      });
      await grantProjectRoles(project.id);
      await projectService.assignAffiliate(project.id, comprehensiveDirectorId, {
        businessPartyVersionId: constructionEnterpriseVersionId,
        effectiveFrom,
        changeReason: `Issue665 ${tag} 绑定施工企业`
      });
      await profileService.addParticipatingCompany(project.id, comprehensiveDirectorId, {
        companyEntityId,
        effectiveFrom,
        changeReason: `Issue665 ${tag} 绑定我方参与公司`
      });
      const updated = await prisma.project.findUniqueOrThrow({
        where: { id: project.id },
        select: { id: true, code: true, operatingLedgerEffectiveDate: true }
      });
      expect(updated.operatingLedgerEffectiveDate?.toISOString().slice(0, 10)).toBe(effectiveFrom);
      return updated;
    }

    async function createAndApproveSimpleTakeover(input: {
      projectId: string;
      contractCode: string;
      contractName: string;
      contractTypeKey:
        | "material_purchase"
        | "equipment_rental"
        | "labor_subcontract"
        | "professional_subcontract"
        | "other"
        | "general_direct_payment";
      contractRelationship: "in_ledger" | "affiliate" | "upward";
      partyBName?: string;
      amountNature?: "fixed" | "uncapped";
      amountYuan?: number;
      signDate?: string;
      historicalSettledYuan: number;
      historicalPaidYuan: number;
      financeConfirmActorId?: string;
    }) {
      const isUpward = input.contractRelationship === "upward";
      const isAffiliate = input.contractRelationship === "affiliate";
      const isUncapped = input.amountNature === "uncapped";
      const partyA =
        isAffiliate || isUpward
          ? { companyId: constructionEnterpriseId, name: constructionEnterpriseName }
          : { companyId: companyEntityId, name: companyEntityName };
      const partyB = isUpward
        ? { companyId: companyEntityId, name: companyEntityName }
        : {
            name: input.partyBName ?? `下游合作单位-${input.contractCode}`,
            contactName: "陈经理",
            contactPhone: "13900001234"
          };

      const created = await simpleTakeoverService.create(contractStaffId, {
        projectId: input.projectId,
        form: {
          contractName: input.contractName,
          contractNo: input.contractCode,
          contractTypeKey: input.contractTypeKey,
          contractRelationship: input.contractRelationship,
          partyA,
          partyB,
          amountNature: isUncapped ? "uncapped" : "fixed",
          ...(isUncapped ? {} : { amountYuan: input.amountYuan ?? 100_000 }),
          taxRatePercent: "13",
          invoiceType: "vat_special",
          pricingMode: isUncapped ? "uncapped_actual_settlement" : "fixed_total_price",
          signDate: input.signDate ?? "2025-03-15",
          paymentTermsText: "按期初确认结算及后续进度支付"
        }
      });

      const pdfBuffer = await makeSamplePdfBuffer(input.contractCode);
      await simpleTakeoverService.uploadSignedScan(created.takeover.id, contractStaffId, {
        originalname: `${input.contractCode}-已签扫描件.pdf`,
        mimetype: "application/pdf",
        size: pdfBuffer.length,
        buffer: pdfBuffer
      });

      await simpleTakeoverService.submitReview(created.takeover.id, contractStaffId);
      await simpleTakeoverService.financeConfirm(
        created.takeover.id,
        input.financeConfirmActorId ?? financeDirectorId,
        {
          historicalSettledYuan: input.historicalSettledYuan,
          historicalPaidYuan: input.historicalPaidYuan,
          confirmationPassword
        }
      );
      return simpleTakeoverService.approveReview(created.takeover.id, contractDirectorId, {
        confirmationPassword
      });
    }

    beforeAll(async () => {
      assertIsolatedIssue665DatabaseUrl(process.env.DATABASE_URL);
      const secret = process.env.OPERATING_LEDGER_DB_WRITE_SECRET?.trim();
      if (!secret || secret.length < 16) {
        throw new Error("OPERATING_LEDGER_DB_WRITE_SECRET 未配置，无法执行真实 PG16 经营账测试");
      }

      const mockSms = {
        available: jest.fn(() => true),
        send: jest.fn(async (phone: string, businessLabel?: string, nodeName?: string) => {
          smsCalls.push({ phone, businessLabel, nodeName });
          return { status: "sent" as const };
        })
      };

      moduleRef = await Test.createTestingModule({
        imports: [AppModule]
      })
        .overrideProvider(ApprovalSmsService)
        .useValue(mockSms)
        .compile();

      prisma = moduleRef.get(PrismaService);
      projectService = moduleRef.get(ProjectService);
      profileService = moduleRef.get(ProjectOperatingProfileService);
      simpleTakeoverService = moduleRef.get(ContractSimpleTakeoverService);
      operatingLedger = moduleRef.get(OperatingLedgerService);
      registry = moduleRef.get(OperatingSourceAdapterRegistry);
      replayService = moduleRef.get(OperatingSourceReplayService);
      projectionService = moduleRef.get(OperatingProjectionService);
      paymentRequestService = moduleRef.get(PaymentRequestService);
      auditService = moduleRef.get(AuditService);

      // Seed OperatingLedgerWriteSecret when connected as DB owner (restricted runtime roles
      // such as `jiangkong_runtime` receive 42501 because the DB owner pre-seeded the secret).
      try {
        await prisma.$executeRaw`
          INSERT INTO public."OperatingLedgerWriteSecret" ("id", "secretHash")
          VALUES (1, public.crypt(${secret}, public.gen_salt('bf')))
          ON CONFLICT ("id") DO UPDATE SET "secretHash" = EXCLUDED."secretHash"
        `;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!message.includes("42501") && !message.includes("permission denied")) {
          throw error;
        }
      }

      // Hard assertion: real PostgreSQL triggers & sealed upward guards MUST be installed and active!
      const triggers = await prisma.$queryRaw<Array<{ tgname: string; tgenabled: string }>>`
        SELECT tgname, tgenabled::text AS tgenabled
        FROM pg_trigger
        WHERE tgrelid = 'public."Project"'::regclass
          AND NOT tgisinternal
          AND tgname IN ('Project_reject_initial_operating_ledger', 'Project_activate_operating_ledger')
        ORDER BY tgname
      `;
      expect(triggers.map((row) => row.tgname)).toEqual([
        "Project_activate_operating_ledger",
        "Project_reject_initial_operating_ledger"
      ]);
      expect(triggers.every((row) => row.tgenabled !== "D")).toBe(true);

      const upwardSealTrigger = await prisma.$queryRaw<Array<{ tgname: string; tgenabled: string }>>`
        SELECT tgname, tgenabled::text AS tgenabled
        FROM pg_trigger
        WHERE tgrelid = 'public."ContractVersion"'::regclass
          AND NOT tgisinternal
          AND tgname = 'jg_generated_upward_seal_version'
      `;
      expect(upwardSealTrigger).toHaveLength(1);
      expect(upwardSealTrigger[0]!.tgenabled).not.toBe("D");

      const upwardCheckConstraint = await prisma.$queryRaw<Array<{ conname: string }>>`
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'public."ContractVersion"'::regclass
          AND conname = 'ContractVersion_upward_draft_source_check'
      `;
      expect(upwardCheckConstraint).toHaveLength(1);

      // Seed actors & global positions
      const actorPasswordHash = await hash(confirmationPassword, 4);
      financeStaffPhone = `1880006${suffix.slice(0, 4)}`;
      const [
        contractStaff,
        contractDirector,
        financeDirector,
        financeStaff,
        comprehensiveDirector,
        employeeApplicant
      ] = await Promise.all([
        prisma.user.create({
          data: { name: `665合同经办-${suffix}`, phone: `1880001${suffix.slice(0, 4)}`, isActive: true, passwordHash: actorPasswordHash }
        }),
        prisma.user.create({
          data: { name: `665合同主管-${suffix}`, phone: `1880002${suffix.slice(0, 4)}`, isActive: true, passwordHash: actorPasswordHash }
        }),
        prisma.user.create({
          data: { name: `665财务主管-${suffix}`, phone: `1880003${suffix.slice(0, 4)}`, isActive: true, passwordHash: actorPasswordHash }
        }),
        prisma.user.create({
          data: { name: `665出纳-${suffix}`, phone: financeStaffPhone, isActive: true, passwordHash: actorPasswordHash }
        }),
        prisma.user.create({
          data: { name: `665综合主管-${suffix}`, phone: `1880005${suffix.slice(0, 4)}`, isActive: true, passwordHash: actorPasswordHash }
        }),
        prisma.user.create({
          data: { name: `665报销员工-${suffix}`, phone: `1880004${suffix.slice(0, 4)}`, isActive: true, passwordHash: actorPasswordHash }
        })
      ]);
      contractStaffId = contractStaff.id;
      contractDirectorId = contractDirector.id;
      financeDirectorId = financeDirector.id;
      financeStaffId = financeStaff.id;
      comprehensiveDirectorId = comprehensiveDirector.id;
      employeeApplicantId = employeeApplicant.id;

      const [
        contractStaffPosId,
        contractDirectorPosId,
        financeDirectorPosId,
        financeStaffPosId,
        comprehensiveDirectorPosId
      ] = await Promise.all([
        ensurePosition("contract_staff", "合同经办"),
        ensurePosition("contract_director", "合同主管"),
        ensurePosition("finance_director", "财务主管"),
        ensurePosition("finance_staff", "出纳"),
        ensurePosition("comprehensive_director", "综合主管")
      ]);
      await prisma.userPosition.createMany({
        data: [
          { userId: contractStaffId, positionId: contractStaffPosId },
          { userId: contractDirectorId, positionId: contractDirectorPosId },
          { userId: financeDirectorId, positionId: financeDirectorPosId },
          { userId: financeStaffId, positionId: financeStaffPosId },
          { userId: comprehensiveDirectorId, positionId: comprehensiveDirectorPosId }
        ]
      });

      // Seed construction enterprise (BusinessParty) & our participating company (CompanyEntity)
      constructionEnterpriseName = `云南建工合成施工总包-${suffix}`;
      const enterpriseCreditCode = `91530100${suffix.toUpperCase()}88`;
      const enterprise = await prisma.businessParty.create({
        data: {
          name: constructionEnterpriseName,
          normalizedName: constructionEnterpriseName,
          unifiedSocialCreditCode: enterpriseCreditCode,
          status: "active",
          createdByUserId: financeDirectorId
        }
      });
      const enterpriseVersion = await prisma.businessPartyVersion.create({
        data: {
          businessPartyId: enterprise.id,
          versionNo: 1,
          snapshot: {
            type: "organization",
            name: constructionEnterpriseName,
            unifiedSocialCreditCode: enterpriseCreditCode,
            attachments: []
          },
          createdByUserId: financeDirectorId
        }
      });
      constructionEnterpriseId = enterprise.id;
      constructionEnterpriseVersionId = enterpriseVersion.id;

      companyEntityName = `云南建工合成参与公司-${suffix}`;
      companyCreditCode = `91530100${suffix.toUpperCase()}66`;
      const company = await prisma.companyEntity.create({
        data: {
          name: companyEntityName,
          unifiedSocialCreditCode: companyCreditCode,
          dataStatus: "complete",
          isActive: true
        }
      });
      const companyVersion = await prisma.companyEntityVersion.create({
        data: {
          companyEntityId: company.id,
          versionNo: 1,
          name: companyEntityName,
          unifiedSocialCreditCode: companyCreditCode,
          isActive: true,
          action: "create",
          actorUserId: financeDirectorId
        }
      });
      await prisma.companyEntity.update({
        where: { id: company.id },
        data: { currentVersionNo: 1 }
      });
      companyEntityId = company.id;
      companyEntityVersionId = companyVersion.id;
    });

    afterAll(async () => {
      await moduleRef?.close();
    });

    it("1. 自动启用经营账：遵守 Project_reject_initial_operating_ledger 与 Project_activate_operating_ledger 触发器", async () => {
      // Trigger 1: direct project creation with non-null operatingLedgerEffectiveDate MUST fail.
      await expect(
        prisma.project.create({
          data: {
            code: `XM-665-REJECT-${suffix}`,
            name: "禁止创建时直接启账测试项目",
            isActive: true,
            operatingLedgerEffectiveDate: new Date("2026-10-16T00:00:00.000Z")
          }
        })
      ).rejects.toThrow("经营账生效日必须在项目创建后通过项目设置启用");

      // Order A: bind affiliate first -> still NULL; then add participating company -> auto-activates!
      const projectA = await prisma.project.create({
        data: { code: `XM-665-ACT-A-${suffix}`, name: "自动启账顺序A", isActive: true }
      });
      await grantProjectRoles(projectA.id);

      await projectService.assignAffiliate(projectA.id, comprehensiveDirectorId, {
        businessPartyVersionId: constructionEnterpriseVersionId,
        effectiveFrom: "2026-10-16",
        changeReason: "先绑施工企业"
      });
      const midA = await prisma.project.findUniqueOrThrow({
        where: { id: projectA.id },
        select: { operatingLedgerEffectiveDate: true }
      });
      expect(midA.operatingLedgerEffectiveDate).toBeNull();

      await profileService.addParticipatingCompany(projectA.id, comprehensiveDirectorId, {
        companyEntityId,
        effectiveFrom: "2026-10-16",
        changeReason: "再绑参与公司触发自动启账"
      });
      const activatedA = await prisma.project.findUniqueOrThrow({
        where: { id: projectA.id },
        select: { operatingLedgerEffectiveDate: true }
      });
      expect(activatedA.operatingLedgerEffectiveDate?.toISOString().slice(0, 10)).toBe(
        "2026-10-16"
      );

      // Order B: add participating company first (2026-10-10) -> still NULL; then bind affiliate (2026-10-16) -> auto-activates to max(10-10, 10-16) = 2026-10-16!
      const projectB = await prisma.project.create({
        data: { code: `XM-665-ACT-B-${suffix}`, name: "自动启账顺序B", isActive: true }
      });
      await grantProjectRoles(projectB.id);

      await profileService.addParticipatingCompany(projectB.id, comprehensiveDirectorId, {
        companyEntityId,
        effectiveFrom: "2026-10-10",
        changeReason: "先绑参与公司"
      });
      const midB = await prisma.project.findUniqueOrThrow({
        where: { id: projectB.id },
        select: { operatingLedgerEffectiveDate: true }
      });
      expect(midB.operatingLedgerEffectiveDate).toBeNull();

      await projectService.assignAffiliate(projectB.id, comprehensiveDirectorId, {
        businessPartyVersionId: constructionEnterpriseVersionId,
        effectiveFrom: "2026-10-16",
        changeReason: "再绑施工企业触发自动启账"
      });
      const activatedB = await prisma.project.findUniqueOrThrow({
        where: { id: projectB.id },
        select: { operatingLedgerEffectiveDate: true }
      });
      expect(activatedB.operatingLedgerEffectiveDate?.toISOString().slice(0, 10)).toBe(
        "2026-10-16"
      );
    });

    it("2. 下游结算类历史接管全矩阵（早于生效日签约）：paid<settled / paid==settled / paid>settled / 0结算0已付 / 无固定总价，且绝不扣减可用资金", async () => {
      const project = await createAutoActivatedProject("MATRIX", "2026-10-16");

      // (a) paid < settled (JGXM-001 style, signedAt 2025-03-12 < effectiveFrom 2026-10-16)
      const casePartial = await createAndApproveSimpleTakeover({
        projectId: project.id,
        contractCode: `HT-665-PARTIAL-${suffix}`,
        contractName: "表外混凝土历史合同（部分已付）",
        contractTypeKey: "material_purchase",
        contractRelationship: "affiliate",
        partyBName: `昆明建材供应A-${suffix}`,
        amountNature: "fixed",
        amountYuan: 3_000_000,
        signDate: "2025-03-12",
        historicalSettledYuan: 2_731_452.08,
        historicalPaidYuan: 2_356_855.0
      });

      // (b) paid == settled (JGXM-004 style, 100% settled & paid -> unpaid = 0)
      const caseFullPaid = await createAndApproveSimpleTakeover({
        projectId: project.id,
        contractCode: `HT-665-FULL-${suffix}`,
        contractName: "表外钢材历史合同（结清）",
        contractTypeKey: "material_purchase",
        contractRelationship: "affiliate",
        partyBName: `昆明钢材供应B-${suffix}`,
        amountNature: "fixed",
        amountYuan: 500_000,
        signDate: "2025-04-18",
        historicalSettledYuan: 500_000,
        historicalPaidYuan: 500_000
      });

      // (c) paid > settled -> unpaid = 0, excess stays in historical_advance, never booked as cost early
      const caseOverpaid = await createAndApproveSimpleTakeover({
        projectId: project.id,
        contractCode: `HT-665-ADV-${suffix}`,
        contractName: "表内劳务历史合同（含历史预付）",
        contractTypeKey: "labor_subcontract",
        contractRelationship: "in_ledger",
        partyBName: `云南劳务班组C-${suffix}`,
        amountNature: "fixed",
        amountYuan: 400_000,
        signDate: "2025-05-20",
        historicalSettledYuan: 100_000,
        historicalPaidYuan: 160_000
      });

      // (d) settled == 0, paid == 0 -> still appears in contractDrilldown!
      const caseZero = await createAndApproveSimpleTakeover({
        projectId: project.id,
        contractCode: `HT-665-ZERO-${suffix}`,
        contractName: "表内设备租赁历史合同（尚未结算付款）",
        contractTypeKey: "equipment_rental",
        contractRelationship: "in_ledger",
        partyBName: `云南机械租赁D-${suffix}`,
        amountNature: "fixed",
        amountYuan: 200_000,
        signDate: "2025-06-01",
        historicalSettledYuan: 0,
        historicalPaidYuan: 0
      });

      // (e) uncapped contract -> unknownContractCount = 1, known subtotal stays accurate
      const caseUncapped = await createAndApproveSimpleTakeover({
        projectId: project.id,
        contractCode: `HT-665-UNCAP-${suffix}`,
        contractName: "表外专业分包历史合同（无固定总价）",
        contractTypeKey: "professional_subcontract",
        contractRelationship: "affiliate",
        partyBName: `云南专业分包E-${suffix}`,
        amountNature: "uncapped",
        signDate: "2025-07-01",
        historicalSettledYuan: 50_000,
        historicalPaidYuan: 20_000
      });

      // Verify historical_advance balance account for paid > settled (¥60,000.00 = 6000000 cents)
      const advanceAccount = await prisma.contractTakeoverBalanceAccount.findFirst({
        where: {
          takeoverId: caseOverpaid.takeover.id,
          balanceType: "historical_advance"
        }
      });
      expect(advanceAccount).not.toBeNull();
      expect(advanceAccount!.balanceCents).toBe(6_000_000n);

      // Verify projection & funds overview
      const view = await projectionService.getProjectView(financeDirectorId, {
        projectId: project.id,
        numericProtocolVersion: 2
      });
      // Redline Q3: historical paid MUST NOT touch availableFunds or project cash outflows!
      expect(view.distribution.cashCeilingCents).toBe("0");
      expect(view.actualFunds.confirmedProjectOutflowsCents).toBe("0");
      expect(view.actualFunds.netProjectCashPositionCents).toBe("0");

      // Confirmed cost = sum of settled amounts ONLY (excess ¥60,000 advance NEVER booked as cost early!):
      // 2,731,452.08 + 500,000 + 100,000 + 0 + 50,000 = 3,381,452.08
      expect(view.operating.confirmedCostYuan).toBe("3381452.0800");
      // Downstream payable = (2,731,452.08 - 2,356,855.00) + 0 + 0 + 0 + (50,000 - 20,000) = 404,597.08
      expect(view.operating.payableCents).toBe("40459708");

      const overview = await projectService.getOperatingFundsOverview(
        project.id,
        financeDirectorId
      );
      expect(overview.cash.availableFundsCents).toBe("0");
      expect(overview.cash.actualPaidCents).toBe("0");
      // Known downstream contract total = 3,000,000 + 500,000 + 400,000 + 200,000 = 4,100,000.0000; 1 uncapped
      expect(overview.business.unknownContractCount).toBe(1);
      expect(overview.business.knownEffectiveContractAmountYuan).toBe("4100000.0000");
      expect(overview.business.effectiveContractAmountYuan).toBeNull();
      expect(overview.business.effectiveSettlementAmountCents).toBe("338145208");

      // All 5 active contracts appear in contractDrilldown (including settled=0, paid=0)
      expect(overview.contractDrilldown).toHaveLength(5);
      const byContractId = new Map(
        overview.contractDrilldown.map((row) => [row.contractKey, row])
      );

      expect(byContractId.get(casePartial.takeover.contractId)).toMatchObject({
        contractCode: `HT-665-PARTIAL-${suffix}`,
        settledCents: "273145208",
        paidCents: "235685500",
        unpaidCents: "37459708",
        contractRelationship: "outside"
      });
      expect(byContractId.get(caseFullPaid.takeover.contractId)).toMatchObject({
        contractCode: `HT-665-FULL-${suffix}`,
        settledCents: "50000000",
        paidCents: "50000000",
        unpaidCents: "0",
        contractRelationship: "outside"
      });
      expect(byContractId.get(caseOverpaid.takeover.contractId)).toMatchObject({
        contractCode: `HT-665-ADV-${suffix}`,
        settledCents: "10000000",
        paidCents: "16000000",
        unpaidCents: "0",
        historicalAdvanceBalanceCents: "6000000",
        contractRelationship: "inside"
      });
      expect(byContractId.get(caseZero.takeover.contractId)).toMatchObject({
        contractCode: `HT-665-ZERO-${suffix}`,
        settledCents: "0",
        paidCents: "0",
        unpaidCents: "0",
        contractRelationship: "inside"
      });
      expect(byContractId.get(caseUncapped.takeover.contractId)).toMatchObject({
        contractCode: `HT-665-UNCAP-${suffix}`,
        amountNature: "uncapped",
        contractAmountYuan: null,
        settledCents: "5000000",
        paidCents: "2000000",
        unpaidCents: "3000000",
        contractRelationship: "outside"
      });

      const consistency = await replayService.compareProject(project.id, financeDirectorId);
      expect(consistency.consistent).toBe(true);
      expect(consistency.summary.differenceCount).toBe(0);
    });

    it("3. 下游直接付款历史接管（general_direct_payment）确认 generic_historical_cost；下游其他合同（other）走结算成本与应付；历史遗留 other+direct_payment 兼容保持直付", async () => {
      const project = await createAutoActivatedProject("GENERIC", "2026-10-16");

      const genericTakeover = await createAndApproveSimpleTakeover({
        projectId: project.id,
        contractCode: `HT-665-GEN-${suffix}`,
        contractName: "工程检测技术服务直接付款历史合同",
        contractTypeKey: "general_direct_payment",
        contractRelationship: "in_ledger",
        partyBName: `云南工程检测机构-${suffix}`,
        amountNature: "fixed",
        amountYuan: 180_000,
        signDate: "2025-04-10",
        historicalSettledYuan: 0,
        historicalPaidYuan: 75_000
      });

      const openingPaidFact = await prisma.operatingFact.findUnique({
        where: {
          sourceType_sourceBusinessId: {
            sourceType: CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
            sourceBusinessId: simpleTakeoverOpeningPaidSourceBusinessId(
              genericTakeover.takeover.id
            )
          }
        },
        include: { impacts: true }
      });
      expect(openingPaidFact).not.toBeNull();
      expect(openingPaidFact!.factKind).toBe("expense");
      expect(openingPaidFact!.impacts).toHaveLength(1);
      expect(openingPaidFact!.impacts[0]).toMatchObject({
        impactKind: "confirmed_cost",
        costCategoryCode: "other_project_cost",
        amountCents: 7_500_000n,
        direction: "increase"
      });

      const view = await projectionService.getProjectView(financeDirectorId, {
        projectId: project.id,
        numericProtocolVersion: 2
      });
      expect(view.operating.confirmedCostYuan).toBe("75000.0000");
      expect(view.operating.payableCents).toBe("0");
      expect(view.distribution.cashCeilingCents).toBe("0");
      expect(view.actualFunds.confirmedProjectOutflowsCents).toBe("0");

      const overview = await projectService.getOperatingFundsOverview(
        project.id,
        financeDirectorId
      );
      expect(overview.cash.availableFundsCents).toBe("0");
      expect(overview.contractDrilldown).toHaveLength(1);
      expect(overview.contractDrilldown[0]).toMatchObject({
        contractKey: genericTakeover.takeover.contractId,
        contractCode: `HT-665-GEN-${suffix}`,
        historicalDirectCostCents: "7500000",
        unpaidCents: "0"
      });

      const consistency = await replayService.compareProject(project.id, financeDirectorId);
      expect(consistency.consistent).toBe(true);
      expect(consistency.summary.differenceCount).toBe(0);

      // 3b. 其他合同（other，settlement_required）期初已结 90,000、期初已付 40,000 -> other_project_cost + 应付 50,000
      const otherProject = await createAutoActivatedProject("OTHER-SETTLE", "2026-10-16");
      const otherTakeover = await createAndApproveSimpleTakeover({
        projectId: otherProject.id,
        contractCode: `HT-665-OTH-${suffix}`,
        contractName: "检测监测其他需结算历史合同",
        contractTypeKey: "other",
        contractRelationship: "in_ledger",
        partyBName: `云南检测监测公司-${suffix}`,
        amountNature: "fixed",
        amountYuan: 200_000,
        signDate: "2025-04-12",
        historicalSettledYuan: 90_000,
        historicalPaidYuan: 40_000
      });
      const otherImpacts = await prisma.operatingImpactEntry.findMany({
        where: { projectId: otherProject.id, impactKind: "confirmed_cost" }
      });
      expect(otherImpacts).toHaveLength(1);
      expect(otherImpacts[0]).toMatchObject({
        costCategoryCode: "other_project_cost",
        amountCents: 9_000_000n,
        direction: "increase"
      });
      const otherView = await projectionService.getProjectView(financeDirectorId, {
        projectId: otherProject.id,
        numericProtocolVersion: 2
      });
      expect(otherView.operating.confirmedCostYuan).toBe("90000.0000");
      expect(otherView.operating.payableCents).toBe("5000000");
      const otherOverview = await projectService.getOperatingFundsOverview(
        otherProject.id,
        financeDirectorId
      );
      expect(otherOverview.contractDrilldown[0]).toMatchObject({
        contractKey: otherTakeover.takeover.contractId,
        contractCode: `HT-665-OTH-${suffix}`,
        settledCents: "9000000",
        paidCents: "4000000",
        unpaidCents: "5000000",
        historicalDirectCostCents: "0"
      });
      const otherConsistency = await replayService.compareProject(otherProject.id, financeDirectorId);
      expect(otherConsistency.consistent).toBe(true);
      expect(otherConsistency.summary.differenceCount).toBe(0);

      // 3c. 遗留兼容：历史已落库的 contractTypeKey='other' + settlementMode='direct_payment' 仍走 generic_historical_cost
      const legacyProject = await createAutoActivatedProject("LEGACY-DIRECT", "2026-10-16");
      const legacyCreated = await simpleTakeoverService.create(contractStaffId, {
        projectId: legacyProject.id,
        form: {
          contractName: "历史遗留通用直付合同",
          contractNo: `HT-665-LEG-${suffix}`,
          contractTypeKey: "general_direct_payment",
          contractRelationship: "in_ledger",
          partyA: { companyId: companyEntityId, name: companyEntityName },
          partyB: { name: `遗留咨询机构-${suffix}`, contactName: "李经理", contactPhone: "13900001235" },
          amountNature: "fixed",
          amountYuan: 120_000,
          taxRatePercent: "6",
          invoiceType: "vat_general",
          pricingMode: "fixed_total_price",
          signDate: "2025-04-15",
          paymentTermsText: "验收后直付"
        }
      });
      await prisma.contract.update({
        where: { id: legacyCreated.takeover.contractId },
        data: { contractTypeKey: "other" }
      });
      const legacyPdf = await makeSamplePdfBuffer(`HT-665-LEG-${suffix}`);
      await simpleTakeoverService.uploadSignedScan(legacyCreated.takeover.id, contractStaffId, {
        originalname: `HT-665-LEG-${suffix}.pdf`,
        mimetype: "application/pdf",
        size: legacyPdf.length,
        buffer: legacyPdf
      });
      await simpleTakeoverService.submitReview(legacyCreated.takeover.id, contractStaffId);
      await simpleTakeoverService.financeConfirm(legacyCreated.takeover.id, financeDirectorId, {
        historicalSettledYuan: 0,
        historicalPaidYuan: 25_000,
        confirmationPassword
      });
      await simpleTakeoverService.approveReview(legacyCreated.takeover.id, contractDirectorId, {
        confirmationPassword
      });
      const legacyFact = await prisma.operatingFact.findUnique({
        where: {
          sourceType_sourceBusinessId: {
            sourceType: CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
            sourceBusinessId: simpleTakeoverOpeningPaidSourceBusinessId(legacyCreated.takeover.id)
          }
        },
        include: { impacts: true }
      });
      expect(legacyFact?.factKind).toBe("expense");
      expect(legacyFact?.impacts).toEqual([
        expect.objectContaining({
          impactKind: "confirmed_cost",
          costCategoryCode: "other_project_cost",
          amountCents: 2_500_000n,
          direction: "increase"
        })
      ]);
      const legacyOverview = await projectService.getOperatingFundsOverview(
        legacyProject.id,
        financeDirectorId
      );
      expect(legacyOverview.contractDrilldown[0]).toMatchObject({
        contractKey: legacyCreated.takeover.contractId,
        historicalDirectCostCents: "2500000",
        unpaidCents: "0"
      });
      const legacyConsistency = await replayService.compareProject(legacyProject.id, financeDirectorId);
      expect(legacyConsistency.consistent).toBe(true);
      expect(legacyConsistency.summary.differenceCount).toBe(0);
    });

    it("4. 对上历史接管（settled & received）：记入内部应收/冲销、独立标识 isInternalUpward 且严格排除于下游合同额/成本/未付", async () => {
      // Create project with 2025-01-01 affiliate + participating company, then set operatingLedgerEffectiveDate = 2026-10-16
      // so pre-effective-date upward historical settlement & receipt pass every PG16 period invariant.
      const code = `XM-665-UPWARD-${randomUUID().slice(0, 5).toUpperCase()}`;
      const project = await prisma.project.create({
        data: { code, name: "Issue665验收项目-UPWARD", isActive: true }
      });
      await grantProjectRoles(project.id);
      await projectService.assignAffiliate(project.id, comprehensiveDirectorId, {
        businessPartyVersionId: constructionEnterpriseVersionId,
        effectiveFrom: "2025-01-01",
        changeReason: "Issue665 UPWARD 绑定施工企业"
      });
      await profileService.addParticipatingCompany(project.id, comprehensiveDirectorId, {
        companyEntityId,
        effectiveFrom: "2025-01-01",
        changeReason: "Issue665 UPWARD 绑定我方参与公司"
      });
      await profileService.updateProfile(project.id, financeDirectorId, {
        operatingLedgerEffectiveDate: "2026-10-16"
      });

      const activeAffiliate = await prisma.projectAffiliateAssignment.findFirstOrThrow({
        where: { projectId: project.id, endedAt: null }
      });

      const downstream = await createAndApproveSimpleTakeover({
        projectId: project.id,
        contractCode: `HT-665-DN-${suffix}`,
        contractName: "下游分包参照合同",
        contractTypeKey: "labor_subcontract",
        contractRelationship: "in_ledger",
        partyBName: `云南下游班组F-${suffix}`,
        amountNature: "fixed",
        amountYuan: 100_000,
        signDate: "2025-03-01",
        historicalSettledYuan: 40_000,
        historicalPaidYuan: 10_000
      });

      // Production-valid upward historical takeover (Option A: ContractTakeoverActivationService
      // `takeoverLevel: "NONE"` + `isHistoricalUpwardDraft(draftData)` + `historicalUpwardAuthority`,
      // keeping ContractVersion.signingSubjectType="our_company" so PG16 trigger 20261110090000 passes cleanly).
      const upwardSignedAt = new Date("2025-02-20T00:00:00.000Z");
      const upwardSettledAt = new Date("2025-05-01T00:00:00.000Z");
      const upwardReceivedAt = new Date("2025-06-15T00:00:00.000Z");
      const upwardActivatedAt = new Date("2026-10-20T08:00:00.000Z");
      const upwardCode = `DS-665-UP-${suffix}`;
      const upwardContract = await prisma.contract.create({
        data: {
          projectId: project.id,
          code: upwardCode,
          temporaryCode: upwardCode,
          name: "施工企业对我方内部专业分包历史合同",
          counterparty: constructionEnterpriseName,
          companyEntityId,
          companyEntityName,
          contractTypeKey: "professional_subcontract",
          source: "historical_takeover"
        }
      });
      const upwardVersion = await prisma.contractVersion.create({
        data: {
          contractId: upwardContract.id,
          versionNo: 1,
          changeType: "historical_takeover",
          status: "effective",
          effectiveAt: upwardActivatedAt,
          amountCents: 200_000_000n,
          numericProtocolVersion: 1,
          amountLimitType: "capped",
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: companyEntityId,
          companyEntityVersionId,
          companyEntityNameSnapshot: companyEntityName,
          companyEntityCreditCodeSnapshot: companyCreditCode,
          draftData: {
            historicalTakeover: true,
            relationship: "upward",
            historicalUpwardAuthority: {
              affiliate: {
                assignmentId: activeAffiliate.id,
                businessPartyVersionId: constructionEnterpriseVersionId,
                name: constructionEnterpriseName,
                creditCode: `91530100${suffix.toUpperCase()}88`
              },
              companyEntityId,
              companyEntityVersionId,
              companyName: companyEntityName
            }
          },
          templateSnapshot: {},
          clauseSnapshot: []
        }
      });
      const upwardTerms = await prisma.paymentTermsVersion.create({
        data: {
          contractId: upwardContract.id,
          contractVersionId: upwardVersion.id,
          versionNo: 1,
          status: "effective",
          originalText: "对上内部专业分包按结算进度拨付"
        }
      });
      const upwardTakeover = await prisma.contractTakeover.create({
        data: {
          projectId: project.id,
          contractId: upwardContract.id,
          contractVersionId: upwardVersion.id,
          paymentTermsVersionId: upwardTerms.id,
          takeoverLevel: "NONE",
          takeoverStatus: "confirmed",
          lifecycleStatus: "in_progress",
          signedAt: upwardSignedAt,
          historicalSettledCents: 80_000_000n,
          historicalPaidCents: 50_000_000n,
          historicalAdvancePaidCents: 0n,
          createdByUserId: contractStaffId,
          confirmedByUserId: contractDirectorId,
          confirmedAt: upwardActivatedAt,
          historicalBalanceConfirmedByUserId: financeDirectorId,
          historicalBalanceConfirmedAt: upwardActivatedAt,
          activatedByUserId: contractDirectorId,
          activatedAt: upwardActivatedAt,
          activationIdempotencyKey: `upward-takeover-665:${upwardCode}`
        }
      });
      await prisma.contractTakeoverContractFacts.create({
        data: {
          takeoverId: upwardTakeover.id,
          signedAt: upwardSignedAt,
          historicalSettledCents: 80_000_000n,
          performanceStatus: "performing",
          paymentTermsSnapshot: { originalText: "对上内部专业分包按结算进度拨付" },
          contractFactsSnapshot: {
            contractTitle: upwardContract.name,
            counterpartyName: constructionEnterpriseName,
            contractAmountCents: "200000000",
            settlementCutoffDate: upwardSettledAt.toISOString()
          },
          confirmedRevision: 1,
          confirmedByUserId: contractDirectorId,
          confirmedAt: upwardActivatedAt,
          updatedByUserId: contractDirectorId
        }
      });
      const upwardSettlement = await prisma.settlement.create({
        data: {
          projectId: project.id,
          contractId: upwardContract.id,
          contractVersionId: upwardVersion.id,
          paymentTermsVersionId: upwardTerms.id,
          code: `HT-OPEN-${upwardTakeover.id}`,
          periodLabel: "对上历史期初",
          periodEnd: upwardSettledAt,
          status: "effective",
          amountCents: 80_000_000n,
          payableAmountCents: 80_000_000n,
          paidAmountCents: 50_000_000n,
          sourceType: "historical_takeover",
          sourceTakeoverId: upwardTakeover.id,
          isFinal: false,
          createdAt: upwardActivatedAt
        }
      });
      await prisma.contractTakeover.update({
        where: { id: upwardTakeover.id },
        data: { historicalInitialSettlementId: upwardSettlement.id }
      });
      const upwardEvidenceFile = await prisma.fileObject.create({
        data: {
          bucket: "private-local",
          objectKey: `issue665-upward/${upwardCode}-evidence.pdf`,
          originalName: `${upwardCode}-evidence.pdf`,
          mimeType: "application/pdf",
          sizeBytes: 64,
          contentSha256: randomUUID().replace(/-/gu, "") + randomUUID().replace(/-/gu, ""),
          uploadedByUserId: contractDirectorId,
          storageStatus: "active"
        }
      });
      await prisma.contractTakeoverSettlementEvidence.create({
        data: {
          takeoverId: upwardTakeover.id,
          fileId: upwardEvidenceFile.id,
          displayOrder: 0,
          createdByUserId: contractDirectorId
        }
      });
      const upwardReceiptVoucher = await prisma.fileObject.create({
        data: {
          bucket: "private-local",
          objectKey: `issue665-upward/${upwardCode}-receipt.pdf`,
          originalName: `${upwardCode}-receipt.pdf`,
          mimeType: "application/pdf",
          sizeBytes: 64,
          contentSha256: randomUUID().replace(/-/gu, "") + randomUUID().replace(/-/gu, ""),
          uploadedByUserId: financeDirectorId,
          storageStatus: "active"
        }
      });
      const upwardPayment = await prisma.$transaction(async (tx) => {
        const payment = await tx.contractTakeoverHistoricalPayment.create({
          data: {
            takeoverId: upwardTakeover.id,
            rowKey: `upward-receipt-1-${suffix}`,
            sequenceNo: 1,
            amountCents: 50_000_000n,
            paidAt: upwardReceivedAt,
            payerName: constructionEnterpriseName,
            payeeName: companyEntityName,
            paymentMethod: "bank_transfer",
            status: "activated",
            activatedAt: upwardActivatedAt
          }
        });
        await tx.contractTakeoverHistoricalPaymentAllocation.create({
          data: {
            historicalPaymentId: payment.id,
            allocationType: "settlement",
            amountCents: 50_000_000n,
            allocationOrder: 1
          }
        });
        await tx.contractTakeoverHistoricalPaymentVoucher.create({
          data: {
            historicalPaymentId: payment.id,
            fileId: upwardReceiptVoucher.id,
            displayOrder: 0,
            uploadedByUserId: financeDirectorId
          }
        });
        return payment;
      });

      // Replay upward contract, opening settlement, and historical receipt via OperatingSourceReplayService
      await replayService.replaySource(
        { projectId: project.id, sourceType: "contract_version", sourceBusinessId: upwardVersion.id },
        financeDirectorId
      );
      await replayService.replaySource(
        { projectId: project.id, sourceType: "settlement", sourceBusinessId: upwardSettlement.id },
        financeDirectorId
      );
      await replayService.replaySource(
        {
          projectId: project.id,
          sourceType: CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
          sourceBusinessId: upwardPayment.id
        },
        financeDirectorId
      );

      // Redline: upward counterparty (our participating company) must NEVER be ingested into downstream BusinessParty
      const ownCompanyAsBusinessParty = await prisma.businessParty.findUnique({
        where: { normalizedName: companyEntityName }
      });
      expect(ownCompanyAsBusinessParty).toBeNull();

      // Verify upward receivable_increase (800k) and receivable_decrease (500k)
      const upwardReceiptFact = await prisma.operatingFact.findUnique({
        where: {
          sourceType_sourceBusinessId: {
            sourceType: CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
            sourceBusinessId: upwardPayment.id
          }
        },
        include: { impacts: true }
      });
      expect(upwardReceiptFact).not.toBeNull();
      expect(upwardReceiptFact!.impacts).toEqual([
        expect.objectContaining({
          impactKind: "receivable_decrease",
          amountCents: 50_000_000n,
          direction: "decrease"
        })
      ]);

      const view = await projectionService.getProjectView(financeDirectorId, {
        projectId: project.id,
        numericProtocolVersion: 2
      });
      // Internal receivable = 800,000 - 500,000 = 300,000.00
      expect(view.operating.internalReceivableYuan ?? view.operating.internalReceivableCents).toBeDefined();
      if (view.operating.internalReceivableYuan !== undefined) {
        expect(view.operating.internalReceivableYuan).toBe("300000.0000");
      } else {
        expect(view.operating.internalReceivableCents).toBe("30000000");
      }
      // Downstream-only cost (40,000) & downstream-only unpaid (30,000); upward 800k/500k strictly excluded!
      expect(view.operating.confirmedCostYuan).toBe("40000.0000");
      expect(view.operating.payableCents).toBe("3000000");
      expect(view.distribution.cashCeilingCents).toBe("0");

      const overview = await projectService.getOperatingFundsOverview(
        project.id,
        financeDirectorId
      );
      expect(overview.cash.availableFundsCents).toBe("0");
      expect(overview.business.effectiveContractAmountYuan).toBe("100000.0000");
      expect(overview.business.knownEffectiveContractAmountYuan).toBe("100000.0000");
      expect(overview.business.upwardContractAmountYuan).toBe("2000000.0000");
      expect(overview.business.upwardKnownContractAmountYuan).toBe("2000000.0000");
      expect(overview.business.upwardUnknownContractCount).toBe(0);
      expect(overview.business.effectiveSettlementAmountCents).toBe("4000000");

      // Downstream first, upward second with isInternalUpward: true
      expect(overview.contractDrilldown).toHaveLength(2);
      expect(overview.contractDrilldown[0]).toMatchObject({
        contractKey: downstream.takeover.contractId,
        contractRelationship: "inside",
        isInternalUpward: false
      });
      expect(overview.contractDrilldown[1]).toMatchObject({
        contractKey: upwardContract.id,
        contractRelationship: "upward",
        isInternalUpward: true,
        settledCents: "80000000",
        paidCents: "50000000",
        unpaidCents: "30000000"
      });

      const consistency = await replayService.compareProject(project.id, financeDirectorId);
      expect(consistency.consistent).toBe(true);
      expect(consistency.summary.differenceCount).toBe(0);
    });

    it("5. 模拟 jgzg-prod 受控回填脚本：--dry-run 零写入预览 -> --apply 激活+补绑乙方+重放合同/结算/期初已付/费用报销+0差异 -> 二次 --apply 严格幂等", async () => {
      const prodSimCode = `JGXM-SIM-${suffix.toUpperCase()}`;
      const affiliateEffectiveFrom = new Date("2026-10-16T00:00:00.000Z");
      const archivedAt = new Date("2026-12-09T06:00:00.000Z");

      // Seed project matching jgzg-prod: operatingLedgerEffectiveDate = NULL, takeoverStatus = 'preparing',
      // construction enterprise & participating company bound on 2026-10-16, 0 OperatingFact rows.
      const project = await prisma.project.create({
        data: {
          code: prodSimCode,
          name: "生产模拟回填项目",
          isActive: true,
          takeoverStatus: "preparing"
        }
      });
      await grantProjectRoles(project.id);

      const affiliateAssignment = await prisma.projectAffiliateAssignment.create({
        data: {
          projectId: project.id,
          businessPartyId: constructionEnterpriseId,
          businessPartyVersionId: constructionEnterpriseVersionId,
          affiliateNameSnapshot: constructionEnterpriseName,
          affiliateCreditCodeSnapshot: `91530100${suffix.toUpperCase()}88`,
          effectiveFrom: affiliateEffectiveFrom,
          changeReason: "模拟生产初始施工企业",
          assignedByUserId: financeDirectorId
        }
      });
      await prisma.projectParticipatingCompany.create({
        data: {
          projectId: project.id,
          companyEntityId,
          companyEntityVersionId,
          companyNameSnapshot: companyEntityName,
          companyCreditCodeSnapshot: companyCreditCode,
          effectiveFrom: affiliateEffectiveFrom,
          changeReason: "模拟生产初始参与公司",
          addedByUserId: financeDirectorId
        }
      });

      // Helper to seed confirmed historical takeover with party_b.businessPartyVersionId = NULL & 0 OperatingFact
      async function seedLegacyConfirmedTakeover(cfg: {
        code: string;
        name: string;
        partyBName: string;
        contactName: string;
        signedAt: string;
        amountYuan: string;
        settledCents: bigint;
        paidCents: bigint;
      }) {
        const amountCents = BigInt(
          new Prisma.Decimal(cfg.amountYuan).mul(100).toFixed(0)
        );
        const contract = await prisma.contract.create({
          data: {
            projectId: project.id,
            code: cfg.code,
            temporaryCode: cfg.code,
            name: cfg.name,
            counterparty: cfg.partyBName,
            contractTypeKey: "material_purchase",
            source: "historical_takeover",
            companyEntityName: constructionEnterpriseName
          }
        });
        const version = await prisma.contractVersion.create({
          data: {
            contractId: contract.id,
            versionNo: 1,
            changeType: "original",
            status: "effective",
            effectiveAt: archivedAt,
            amountCents,
            amountYuan: new Prisma.Decimal(cfg.amountYuan),
            numericProtocolVersion: 2,
            amountLimitType: "capped",
            signingSubjectType: "affiliate",
            affiliateAssignmentId: affiliateAssignment.id,
            affiliateBusinessPartyVersionId: constructionEnterpriseVersionId,
            affiliateNameSnapshot: constructionEnterpriseName,
            affiliateCreditCodeSnapshot: `91530100${suffix.toUpperCase()}88`,
            draftData: {
              simpleTakeover: {
                entry: "simple_takeover",
                historicalSettledYuan: Number(cfg.settledCents) / 100,
                historicalPaidYuan: Number(cfg.paidCents) / 100,
                originalContractTypeKey: "material_purchase"
              }
            },
            templateSnapshot: {},
            clauseSnapshot: []
          }
        });
        const partyB = await prisma.contractPartySnapshot.create({
          data: {
            contractVersionId: version.id,
            roleKey: "party_b",
            displayOrder: 0,
            businessPartyVersionId: null,
            snapshot: {
              name: cfg.partyBName,
              contactName: cfg.contactName,
              contactPhone: "13800009999"
            }
          }
        });
        const terms = await prisma.paymentTermsVersion.create({
          data: {
            contractId: contract.id,
            contractVersionId: version.id,
            versionNo: 1,
            status: "effective",
            originalText: "按历史合同约定付款"
          }
        });
        const scanFile = await prisma.fileObject.create({
          data: {
            bucket: "private-local",
            objectKey: `issue665-sim/${cfg.code}-scan.pdf`,
            originalName: `${cfg.code}-scan.pdf`,
            mimeType: "application/pdf",
            sizeBytes: 128,
            contentSha256: randomUUID().replace(/-/gu, "") + randomUUID().replace(/-/gu, ""),
            uploadedByUserId: contractStaffId,
            storageStatus: "active"
          }
        });
        await prisma.contractArchiveFile.create({
          data: {
            contractVersionId: version.id,
            fileId: scanFile.id,
            archiveProtocolVersion: 1,
            uploadedByUserId: contractStaffId,
            confirmedByUserId: contractDirectorId,
            confirmedAt: archivedAt,
            status: "confirmed"
          }
        });
        const takeover = await prisma.contractTakeover.create({
          data: {
            projectId: project.id,
            contractId: contract.id,
            contractVersionId: version.id,
            paymentTermsVersionId: terms.id,
            takeoverLevel: "A",
            takeoverStatus: "confirmed",
            lifecycleStatus: "in_progress",
            signedAt: new Date(`${cfg.signedAt}T00:00:00.000Z`),
            historicalSettledCents: cfg.settledCents,
            historicalPaidCents: cfg.paidCents,
            historicalAdvancePaidCents: 0n,
            createdByUserId: contractStaffId,
            confirmedByUserId: contractDirectorId,
            confirmedAt: archivedAt,
            historicalBalanceConfirmedByUserId: financeDirectorId,
            historicalBalanceConfirmedAt: archivedAt,
            activatedByUserId: contractDirectorId,
            activatedAt: archivedAt,
            activationIdempotencyKey: `simple-takeover-sim:${cfg.code}`
          }
        });
        const settlement = await prisma.settlement.create({
          data: {
            projectId: project.id,
            contractId: contract.id,
            contractVersionId: version.id,
            paymentTermsVersionId: terms.id,
            code: `HT-OPEN-${takeover.id}`,
            periodLabel: "历史期初",
            status: "effective",
            amountCents: cfg.settledCents,
            payableAmountCents: cfg.settledCents,
            paidAmountCents: cfg.paidCents,
            sourceType: "historical_takeover",
            sourceTakeoverId: takeover.id,
            isFinal: false,
            createdAt: archivedAt
          }
        });
        await prisma.contractTakeover.update({
          where: { id: takeover.id },
          data: { historicalInitialSettlementId: settlement.id }
        });
        const evidenceFile = await prisma.fileObject.create({
          data: {
            bucket: "private-local",
            objectKey: `issue665-sim/${cfg.code}-evidence.pdf`,
            originalName: `${cfg.code}-evidence.pdf`,
            mimeType: "application/pdf",
            sizeBytes: 128,
            contentSha256: randomUUID().replace(/-/gu, "") + randomUUID().replace(/-/gu, ""),
            uploadedByUserId: contractDirectorId,
            storageStatus: "active"
          }
        });
        await prisma.contractTakeoverSettlementEvidence.create({
          data: {
            takeoverId: takeover.id,
            fileId: evidenceFile.id,
            displayOrder: 0,
            createdByUserId: contractDirectorId
          }
        });
        return { contract, version, partyB, takeover, settlement };
      }

      const sim1 = await seedLegacyConfirmedTakeover({
        code: `HT-SIM-001-${suffix}`,
        name: "模拟JGXM-001历史表外合同1",
        partyBName: `模拟混凝土生产商-${suffix}`,
        contactName: "李工",
        signedAt: "2025-03-12",
        amountYuan: "2000000.0000",
        settledCents: 173_145_208n,
        paidCents: 135_685_500n
      });
      const sim2 = await seedLegacyConfirmedTakeover({
        code: `HT-SIM-002-${suffix}`,
        name: "模拟JGXM-001历史表外合同2",
        partyBName: `模拟钢材贸易商-${suffix}`,
        contactName: "周工",
        signedAt: "2025-05-08",
        amountYuan: "1200000.0000",
        settledCents: 100_000_000n,
        paidCents: 100_000_000n
      });

      // Seed an approved & paid ExpenseClaim with 0 OperatingFact rows
      const claimApprovedAt = new Date("2026-11-15T08:00:00.000Z");
      const claimPaidAt = new Date("2026-11-16T08:00:00.000Z");
      const claimCode = `BX-SIM-${suffix.toUpperCase()}`;
      const claim = await prisma.expenseClaim.create({
        data: {
          code: claimCode,
          claimType: "reimbursement",
          status: "paid",
          projectId: project.id,
          companyEntityId,
          companyEntityNameSnapshot: companyEntityName,
          costBearingCompanySpecified: true,
          costBearingCompanyEntityId: companyEntityId,
          applicantUserId: employeeApplicantId,
          applicantNameSnapshot: `665报销员工-${suffix}`,
          applicantPhoneSnapshot: `1880004${suffix.slice(0, 4)}`,
          handledByUserId: employeeApplicantId,
          handledByNameSnapshot: `665报销员工-${suffix}`,
          reason: "模拟生产零星办公及材料报销",
          requestedAmountCents: 125_000n,
          requestedAmountYuan: new Prisma.Decimal("1250.0000"),
          companyPayableAmountCents: 125_000n,
          fundedAmountCents: 125_000n,
          paymentSubject: "company",
          paymentSubjectCompanyEntityId: companyEntityId,
          paymentSubjectNameSnapshot: companyEntityName,
          submittedAt: claimApprovedAt,
          approvedAt: claimApprovedAt,
          createdAt: claimApprovedAt
        }
      });
      await prisma.expenseClaimLine.create({
        data: {
          expenseClaimId: claim.id,
          sortOrder: 1,
          expenseCategory: "办公费",
          occurredOn: new Date("2026-11-14T00:00:00.000Z"),
          purpose: "施工现场打印耗材",
          receiptCount: 2,
          amountCents: 125_000n,
          amountYuan: new Prisma.Decimal("1250.0000"),
          evidenceType: "invoice"
        }
      });
      const claimApproval = await prisma.approvalInstance.create({
        data: {
          flowType: "expense_claim.approve",
          businessType: "expense_claim",
          businessId: claim.id,
          status: "approved",
          currentNodeIndex: 0,
          frozenNodes: [{ key: "finance_director", label: "财务主管" }],
          applicantUserId: employeeApplicantId,
          createdAt: claimApprovedAt
        }
      });
      await prisma.expenseClaim.update({
        where: { id: claim.id },
        data: { approvalInstanceId: claimApproval.id }
      });
      await prisma.approvalActionLog.create({
        data: {
          approvalInstanceId: claimApproval.id,
          action: "approve",
          actorUserId: financeDirectorId,
          comment: "同意报销",
          createdAt: claimApprovedAt
        }
      });
      const claimVoucher = await prisma.fileObject.create({
        data: {
          bucket: "private-local",
          objectKey: `issue665-sim/${claimCode}-voucher.pdf`,
          originalName: `${claimCode}-voucher.pdf`,
          mimeType: "application/pdf",
          sizeBytes: 64,
          contentSha256: randomUUID().replace(/-/gu, "") + randomUUID().replace(/-/gu, ""),
          uploadedByUserId: financeDirectorId,
          storageStatus: "active"
        }
      });
      await prisma.expenseClaimPaymentExecution.create({
        data: {
          expenseClaimId: claim.id,
          amountCents: 125_000n,
          paidAt: claimPaidAt,
          paymentMethod: "bank_transfer",
          voucherFileId: claimVoucher.id,
          recordedByUserId: financeDirectorId,
          note: "模拟生产报销实付",
          createdAt: claimPaidAt
        }
      });

      const backfillServices = {
        operatingLedger,
        registry,
        replayService,
        audit: auditService,
        operatingProjection: projectionService
      };

      // 5a. --dry-run: STRICTLY ZERO DB MUTATIONS + accurate preview
      const dryRunReport = await runHistoricalTakeoverOperatingBackfill(
        prisma,
        backfillServices,
        { mode: "dry_run", projectCode: prodSimCode }
      );
      expect(dryRunReport.mode).toBe("dry_run");
      expect(dryRunReport.totals.projectsScanned).toBe(1);
      expect(dryRunReport.totals.projectsApplied).toBe(0);
      expect(dryRunReport.projects[0]).toMatchObject({
        projectCode: prodSimCode,
        status: "preview",
        autoActivation: {
          alreadyActive: false,
          canActivate: true,
          activated: false,
          plannedEffectiveDate: "2026-10-16",
          effectiveDateAfter: null
        },
        partyB: {
          unboundDownstreamTakeoversBefore: 2,
          boundCount: 0
        },
        replay: {
          expenseClaimApprovalsDiscovered: 1,
          expenseClaimPaymentsDiscovered: 1
        },
        after: {
          effectiveContractAmountYuan: "3200000.0000",
          settledCents: "273145208",
          paidCents: "235685500",
          unpaidCents: "37459708"
        },
        auditLogRecorded: false
      });

      // Confirm DB remained 100% untouched after --dry-run
      const afterDryRunProject = await prisma.project.findUniqueOrThrow({
        where: { id: project.id },
        select: { operatingLedgerEffectiveDate: true }
      });
      expect(afterDryRunProject.operatingLedgerEffectiveDate).toBeNull();
      const afterDryRunPartyBs = await prisma.contractPartySnapshot.findMany({
        where: { id: { in: [sim1.partyB.id, sim2.partyB.id] } },
        select: { businessPartyVersionId: true }
      });
      expect(afterDryRunPartyBs.every((row) => row.businessPartyVersionId === null)).toBe(true);
      expect(
        await prisma.operatingFact.count({ where: { projectId: project.id } })
      ).toBe(0);

      // 5b. First --apply: activates, binds party_b without altering snapshots/amounts/dates,
      // replays all 8 sources (2 contracts + 2 settlements + 2 opening payments + 1 expense approval + 1 expense payment),
      // leaves availableFunds undeducted by historical paid, verifies compareProject = 0 diffs!
      const applyReport = await runHistoricalTakeoverOperatingBackfill(
        prisma,
        backfillServices,
        { mode: "apply", projectCode: prodSimCode }
      );
      expect(applyReport.mode).toBe("apply");
      expect(applyReport.totals).toMatchObject({
        projectsScanned: 1,
        projectsApplied: 1,
        projectsActivated: 1,
        partyBBoundCount: 2,
        factsCreated: 8,
        factsAlreadyExisted: 0,
        expenseClaimsReplayed: 2,
        compareDiffTotal: 0
      });
      expect(applyReport.projects[0]).toMatchObject({
        status: "applied",
        autoActivation: {
          activated: true,
          effectiveDateAfter: "2026-10-16"
        },
        partyB: {
          boundCount: 2
        },
        replay: {
          factsCreated: 8,
          expenseClaimsReplayed: 2,
          historicalPaidFundsDecreaseImpactCount: 0,
          historicalPaidLeftAvailableFundsUntouched: true
        },
        compareProject: {
          executed: true,
          consistent: true,
          expectedFacts: 8,
          actualFacts: 8,
          differenceCount: 0
        },
        after: {
          operatingLedgerEffectiveDate: "2026-10-16",
          operatingFactCount: 8,
          effectiveContractAmountYuan: "3200000.0000",
          settledCents: "273145208",
          paidCents: "235685500",
          unpaidCents: "37459708",
          availableFundsCents: "0",
          // Only the ¥1,250 real ExpenseClaim payment is a cash outflow; ¥2,356,855 historical paid MUST NOT deduct cash!
          confirmedProjectOutflowsCents: "125000"
        },
        auditLogRecorded: true
      });

      // Verify party_b snapshots preserved exact original name/contact & contract/takeover amounts/dates untouched
      const boundPartyB1 = await prisma.contractPartySnapshot.findUniqueOrThrow({
        where: { id: sim1.partyB.id }
      });
      expect(boundPartyB1.businessPartyVersionId).toBeTruthy();
      expect(boundPartyB1.snapshot).toEqual({
        name: `模拟混凝土生产商-${suffix}`,
        contactName: "李工",
        contactPhone: "13800009999"
      });
      const preservedTakeover1 = await prisma.contractTakeover.findUniqueOrThrow({
        where: { id: sim1.takeover.id }
      });
      expect(preservedTakeover1.signedAt.toISOString().slice(0, 10)).toBe("2025-03-12");
      expect(preservedTakeover1.historicalSettledCents).toBe(173_145_208n);
      expect(preservedTakeover1.historicalPaidCents).toBe(135_685_500n);

      // Verify AuditLog recorded
      const backfillAudit = await prisma.auditLog.findFirst({
        where: {
          action: "operating_ledger.historical_takeover_backfill.apply",
          businessType: "project",
          businessId: project.id
        }
      });
      expect(backfillAudit).not.toBeNull();

      // Verify dashboard overview after backfill
      const overviewAfter = await projectService.getOperatingFundsOverview(
        project.id,
        financeDirectorId
      );
      expect(overviewAfter.cash.availableFundsCents).toBe("0");
      expect(overviewAfter.business.effectiveContractAmountYuan).toBe("3200000.0000");
      expect(overviewAfter.business.effectiveSettlementAmountCents).toBe("273145208");
      expect(overviewAfter.contractDrilldown).toHaveLength(2);

      // 5c. Second --apply: STRICT IDEMPOTENCY (zero duplicate facts, identical projection, 0 diffs)
      const secondApplyReport = await runHistoricalTakeoverOperatingBackfill(
        prisma,
        backfillServices,
        { mode: "apply", projectCode: prodSimCode }
      );
      expect(secondApplyReport.totals).toMatchObject({
        projectsScanned: 1,
        projectsApplied: 1,
        projectsActivated: 0,
        partyBBoundCount: 0,
        factsCreated: 0,
        factsAlreadyExisted: 8,
        expenseClaimsReplayed: 2,
        compareDiffTotal: 0
      });
      expect(
        await prisma.operatingFact.count({ where: { projectId: project.id } })
      ).toBe(8);
      expect(secondApplyReport.projects[0]!.after).toEqual(applyReport.projects[0]!.after);
    });

    it("6. Issue #682 方案 A（零迁移）+ 出纳期初填报：全量真实 PG16 触发器下经 ContractSimpleTakeoverService 完成对上历史合同归档、出纳短信与确认、内部应收投影、看板钻取与对外付款阻断", async () => {
      const project = await createAutoActivatedProject("SIMPLE-UPWARD-682", "2026-10-16");

      // Seed 1 downstream contract to prove upward contract is strictly excluded from downstream commitment/cost/unpaid
      const downstream = await createAndApproveSimpleTakeover({
        projectId: project.id,
        contractCode: `HT-682-DS-${suffix}`,
        contractName: "682对照下游分包合同",
        contractTypeKey: "labor_subcontract",
        contractRelationship: "in_ledger",
        amountYuan: 100_000,
        signDate: "2025-04-01",
        historicalSettledYuan: 40_000,
        historicalPaidYuan: 10_000
      });

      // Full ContractSimpleTakeoverService upward workflow:
      // create -> uploadSignedScan -> submitReview (assert cashier SMS!) -> financeConfirm by finance_staff -> approveReview
      smsCalls.length = 0;
      const created = await simpleTakeoverService.create(contractStaffId, {
        projectId: project.id,
        form: {
          contractName: `682对上历史管材购销-${suffix}`,
          contractTypeKey: "material_purchase",
          contractRelationship: "upward",
          partyA: { companyId: constructionEnterpriseId, name: constructionEnterpriseName },
          partyB: { companyId: companyEntityId, name: companyEntityName },
          amountNature: "fixed",
          amountYuan: 2_915_000,
          taxRatePercent: "13",
          invoiceType: "vat_special",
          pricingMode: "fixed_total_price",
          signDate: "2025-05-10",
          paymentTermsText: "按期初确认结算及对上收款对账"
        }
      });

      const pdfBuffer = await makeSamplePdfBuffer(`UPWARD-682-${suffix}`);
      await simpleTakeoverService.uploadSignedScan(created.takeover.id, contractStaffId, {
        originalname: `upward-682-${suffix}.pdf`,
        mimetype: "application/pdf",
        size: pdfBuffer.length,
        buffer: pdfBuffer
      });

      await simpleTakeoverService.submitReview(created.takeover.id, contractStaffId);
      expect(
        smsCalls.some((call) => call.phone === financeStaffPhone && call.nodeName === "财务")
      ).toBe(true);

      // Cashier (`finance_staff`) confirms historical settled & received amounts
      const financeConfirmed = await simpleTakeoverService.financeConfirm(
        created.takeover.id,
        financeStaffId,
        {
          historicalSettledYuan: 1_500_000,
          historicalPaidYuan: 900_000,
          confirmationPassword
        }
      );
      expect(financeConfirmed.takeover.takeoverStatus).toBe("pending_review");

      // Contract director approves & archives directly on full migrated PG16 (all upward triggers/CHECK active!)
      const approved = await simpleTakeoverService.approveReview(
        created.takeover.id,
        contractDirectorId,
        { confirmationPassword }
      );
      expect(approved.takeover.takeoverStatus).toBe("confirmed");
      expect(approved.contract.code).toMatch(/^DS-\d{4}-\d{3,}$/);
      expect(approved.version.status).toBe("effective");

      // Option A persistence invariants
      const persistedVersion = await prisma.contractVersion.findUniqueOrThrow({
        where: { id: approved.version.id }
      });
      expect(persistedVersion.signingSubjectType).toBe("our_company");
      expect(persistedVersion.affiliateAssignmentId).toBeNull();
      expect(persistedVersion.affiliateBusinessPartyVersionId).toBeNull();
      expect(persistedVersion.affiliateNameSnapshot).toBeNull();
      expect(persistedVersion.affiliateCreditCodeSnapshot).toBeNull();
      expect(persistedVersion.companyEntityIdSnapshot).toBe(companyEntityId);
      expect(persistedVersion.companyEntityVersionId).toBe(companyEntityVersionId);
      expect(persistedVersion.draftData).toMatchObject({
        historicalTakeover: true,
        relationship: "upward",
        historicalUpwardAuthority: {
          companyEntityId,
          companyName: companyEntityName
        }
      });

      // Redlines: our participating company is NEVER ingested as downstream BusinessParty, zero balance accounts
      expect(
        await prisma.businessParty.findUnique({ where: { normalizedName: companyEntityName } })
      ).toBeNull();
      expect(
        await prisma.contractTakeoverBalanceAccount.count({
          where: { takeoverId: created.takeover.id }
        })
      ).toBe(0);

      // Verify OperatingProjection (internal receivable = 1,500,000 - 900,000 = 600,000; downstream cost/unpaid untouched; 0 funds decrease)
      const fundsDecreaseCount = await prisma.operatingImpactEntry.count({
        where: {
          projectId: project.id,
          impactKind: {
            in: [
              "project_funds_decrease",
              "public_cash_funds_decrease",
              "company_funds_decrease"
            ]
          }
        }
      });
      expect(fundsDecreaseCount).toBe(0);

      const view = await projectionService.getProjectView(financeDirectorId, {
        projectId: project.id,
        numericProtocolVersion: 2
      });
      expect(
        view.operating.internalReceivableYuan ?? view.operating.internalReceivableCents
      ).toBeDefined();
      if (view.operating.internalReceivableYuan !== undefined) {
        expect(view.operating.internalReceivableYuan).toBe("600000.0000");
      } else {
        expect(view.operating.internalReceivableCents).toBe("60000000");
      }
      expect(view.operating.confirmedCostYuan).toBe("40000.0000");
      expect(view.operating.payableCents).toBe("3000000");
      expect(view.distribution.cashCeilingCents).toBe("0");

      // Verify getOperatingFundsOverview + contractDrilldown
      const overview = await projectService.getOperatingFundsOverview(
        project.id,
        financeDirectorId
      );
      expect(overview.cash.availableFundsCents).toBe("0");
      expect(overview.business.effectiveContractAmountYuan).toBe("100000.0000");
      expect(overview.business.knownEffectiveContractAmountYuan).toBe("100000.0000");
      expect(overview.business.upwardContractAmountYuan).toBe("2915000.0000");
      expect(overview.business.upwardKnownContractAmountYuan).toBe("2915000.0000");
      expect(overview.business.upwardUnknownContractCount).toBe(0);
      expect(overview.business.effectiveSettlementAmountCents).toBe("4000000");
      expect(overview.contractDrilldown).toHaveLength(2);
      expect(overview.contractDrilldown[0]).toMatchObject({
        contractKey: downstream.takeover.contractId,
        contractRelationship: "inside",
        isInternalUpward: false
      });
      expect(overview.contractDrilldown[1]).toMatchObject({
        contractKey: approved.contract.id,
        contractRelationship: "upward",
        isInternalUpward: true,
        settledCents: "150000000",
        paidCents: "90000000",
        unpaidCents: "60000000"
      });

      // Verify outbound PaymentRequest against upward opening settlement is STRICTLY blocked!
      const persistedTakeover = await prisma.contractTakeover.findUniqueOrThrow({
        where: { id: created.takeover.id }
      });
      expect(persistedTakeover.historicalInitialSettlementId).toBeTruthy();
      await expect(
        paymentRequestService.create(
          {
            sourceType: "settlement",
            settlementId: persistedTakeover.historicalInitialSettlementId!,
            code: `FK-682-UPWARD-BLK-${suffix}`,
            requestedAmountCents: "100000"
          } as never,
          contractStaffId
        )
      ).rejects.toThrow("对上合同不产生对外付款申请");

      // Verify OperatingSourceReplayService.compareProject = 0 diffs!
      const consistency = await replayService.compareProject(project.id, financeDirectorId);
      expect(consistency.consistent).toBe(true);
      expect(consistency.summary.differenceCount).toBe(0);
    });
  }
);
