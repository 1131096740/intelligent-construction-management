import { ConflictException, ForbiddenException } from "@nestjs/common";
import { PDFDocument } from "pdf-lib";
import {
  currentRegisteredPaymentApproval,
  registeredPaymentWriteAuthority
} from "../payment/registered-payment-approval";
import { RegisteredPaymentExecutionService } from "../payment/registered-payment-execution.service";
import {
  reviewApproval,
  withdrawApproval
} from "../payment/payment-request-approval";
import { reviseAndSubmit } from "../payment/payment-request-submission";
import { buildV3DocumentFromRenderInput } from "../approval/approval-pdf-v3-mapper";
import { buildApprovalFormV3Html } from "../approval/approval-pdf-html-renderer";
import { ApprovalFormService } from "../approval/approval-form.service";
import {
  inferSmsDomainFromLabel,
  resolveSmsDomainFromBusinessType
} from "../approval/approval-sms-template-routing";
import { FileService } from "../file/file.service";
import { resolveSidebarRouteForWorkItem } from "../me/navigation-badge-counts";
import { employeeDepartureBlockingReasons } from "../organization/employee-departure-policy";
import { PaymentPlanService } from "./payment-plan.service";

describe("PaymentPlan downstream execution, PDF redaction, auth, SMS, nav, and departure", () => {
  describe("registered payment writeAuthority and cashier workItems for plan-backed child requests", () => {
    it("resolves parent project_fund_plan approval round for currentRegisteredPaymentApproval & writeAuthority", async () => {
      const approvedAt = new Date("2026-12-18T10:00:00.000Z");
      const tx = {
        paymentRequest: {
          findUnique: jest.fn().mockResolvedValue({
            id: "pr-child-1",
            projectId: "proj-1",
            contractId: "c-1",
            contractVersionId: "cv-1",
            sourceType: "signed_settlement",
            paymentSubjectType: "our_company",
            status: "approved_pending_payment",
            requestedAmountCents: 150000n,
            approvedAmountCents: 150000n,
            paidAmountCents: 0n,
            paymentPlanId: "plan-1"
          })
        },
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "cv-1",
            contractId: "c-1",
            signingSubjectType: "our_company",
            status: "effective"
          })
        },
        paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
        paymentPlan: {
          findUnique: jest.fn().mockResolvedValue({
            id: "plan-1",
            projectId: "proj-1",
            status: "approved"
          })
        },
        paymentPlanItem: {
          findFirst: jest.fn().mockResolvedValue({ id: "item-1" })
        },
        approvalInstance: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "inst-plan-1",
              businessType: "project_fund_plan",
              businessId: "plan-1",
              flowType: "payment_plan.approve",
              status: "approved",
              createdAt: approvedAt
            }
          ])
        }
      };

      const round = await currentRegisteredPaymentApproval(tx as never, "pr-child-1");
      expect(round).toMatchObject({
        id: "inst-plan-1",
        businessType: "project_fund_plan",
        businessId: "plan-1",
        flowType: "payment_plan.approve",
        status: "approved"
      });

      const authority = await registeredPaymentWriteAuthority(tx as never, "pr-child-1", 3n);
      expect(authority.approvalRound).toEqual({
        id: "inst-plan-1",
        businessType: "project_fund_plan",
        businessId: "plan-1",
        flowType: "payment_plan.approve",
        status: "approved",
        createdAt: approvedAt.toISOString()
      });
    });

    it("fails closed when parent PaymentPlan is not approved or PaymentPlanItem binding is missing", async () => {
      const txUnapproved = {
        paymentRequest: {
          findUnique: jest.fn().mockResolvedValue({
            id: "pr-child-1",
            projectId: "proj-1",
            paymentPlanId: "plan-1"
          })
        },
        paymentPlan: {
          findUnique: jest.fn().mockResolvedValue({
            id: "plan-1",
            projectId: "proj-1",
            status: "in_approval"
          })
        },
        paymentPlanItem: {
          findFirst: jest.fn().mockResolvedValue({ id: "item-1" })
        },
        approvalInstance: { findMany: jest.fn() }
      };

      expect(await currentRegisteredPaymentApproval(txUnapproved as never, "pr-child-1")).toBeNull();
      expect(txUnapproved.approvalInstance.findMany).not.toHaveBeenCalled();
    });

    it("admits approved plan-backed our_company child PaymentRequests into cashier workItems with plan metadata", async () => {
      const createdAt = new Date("2026-12-18T09:00:00.000Z");
      const tx = {
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "pr-child-1",
              code: "FK-20261218-001",
              projectId: "proj-1",
              contractId: "c-1",
              contractVersionId: "cv-1",
              sourceType: "signed_settlement",
              paymentSubjectType: "our_company",
              status: "approved_pending_payment",
              requestedAmountCents: 200000n,
              approvedAmountCents: 200000n,
              paidAmountCents: 0n,
              remainingWithdrawnCents: null,
              paymentPlanId: "plan-1",
              paymentMatter: "主体钢筋进度款",
              amountCalculationExplanation: null,
              createdAt,
              updatedAt: createdAt
            }
          ]),
          findUnique: jest.fn().mockResolvedValue({
            id: "pr-child-1",
            projectId: "proj-1",
            contractId: "c-1",
            contractVersionId: "cv-1",
            sourceType: "signed_settlement",
            paymentSubjectType: "our_company",
            status: "approved_pending_payment",
            paymentPlanId: "plan-1"
          })
        },
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "cv-1",
            contractId: "c-1",
            signingSubjectType: "our_company",
            status: "effective"
          })
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({ counterparty: "华钢建材" })
        },
        paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
        project: {
          findUnique: jest.fn().mockResolvedValue({ name: "示范项目A" })
        },
        paymentPlan: {
          findMany: jest.fn().mockResolvedValue([
            { id: "plan-1", code: "ZJJH-20261218-001", title: "示范项目A 第51周资金计划" }
          ]),
          findUnique: jest.fn().mockResolvedValue({
            id: "plan-1",
            projectId: "proj-1",
            status: "approved"
          })
        },
        paymentPlanItem: {
          findMany: jest.fn().mockResolvedValue([
            {
              paymentRequestId: "pr-child-1",
              plannedPayerAccountScopeKey: "company:comp-a",
              plannedPayerAccountNameSnapshot: "建工一公司"
            }
          ]),
          findFirst: jest.fn().mockResolvedValue({ id: "item-1" })
        },
        approvalInstance: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "inst-plan-1",
              businessType: "project_fund_plan",
              businessId: "plan-1",
              flowType: "payment_plan.approve",
              status: "approved",
              applicantUserId: "u-submitter",
              createdAt
            }
          ])
        }
      };

      const prisma = {
        $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx))
      };
      const roleResolver = {
        resolveActiveRoleScopesInTransaction: jest.fn().mockResolvedValue(["finance_staff"])
      };

      const service = new RegisteredPaymentExecutionService(prisma as never);
      Object.assign(service, { roles: roleResolver });

      const res = await service.workItems("u-cashier");
      expect(res.total).toBe(1);
      expect(res.items[0]).toMatchObject({
        paymentId: "pr-child-1",
        code: "FK-20261218-001",
        paymentPlanId: "plan-1",
        paymentPlanCode: "ZJJH-20261218-001",
        paymentPlanTitle: "示范项目A 第51周资金计划",
        plannedFundAccountScopeKey: "company:comp-a",
        plannedFundAccountLabel: "建工一公司"
      });
    });

    it("blocks standalone reviewApproval, withdrawApproval, and reviseAndSubmit on plan-backed child PaymentRequests", async () => {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "pr-child-1", status: "approval_pending", updatedAt: new Date() }]),
        paymentRequest: {
          findFirst: jest.fn().mockResolvedValue({
            id: "pr-child-1",
            status: "approval_pending",
            paymentPlanId: "plan-1"
          }),
          findUnique: jest.fn().mockResolvedValue({
            id: "pr-child-1",
            status: "draft",
            paymentPlanId: "plan-1",
            updatedAt: new Date("2026-12-18T00:00:00.000Z")
          })
        }
      };
      const prisma = {
        $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx))
      };

      await expect(
        reviewApproval({ prisma } as never, "pr-child-1", "u-ch", {
          decision: "approve",
          expectedPaymentUpdatedAt: "2026-12-18T00:00:00.000Z",
          expectedApprovalUpdatedAt: "2026-12-18T00:00:00.000Z"
        } as never)
      ).rejects.toThrow(ConflictException);

      await expect(
        withdrawApproval({ prisma, audit: { record: jest.fn() } } as never, "pr-child-1", "u-submitter")
      ).rejects.toThrow(ConflictException);

      await expect(
        reviseAndSubmit(
          { prisma } as never,
          "pr-child-1",
          "u-submitter",
          {
            expectedUpdatedAt: "2026-12-18T00:00:00.000Z",
            requestedAmountCents: "10000"
          } as never
        )
      ).rejects.toThrow(ConflictException);
    });

    it("on final approval advances ALL child requests to approved_pending_payment and notifies cashier ONLY for our_company", async () => {
      const validSha256 = "b".repeat(64);
      const prUpdates: Array<{ where: unknown; data: unknown }> = [];
      const registeredNotifications = {
        dispatchQueued: jest.fn().mockResolvedValue(undefined)
      };

      const tx = {
        paymentPlan: {
          findUnique: jest.fn().mockResolvedValue({
            id: "plan-1",
            code: "ZJJH-20261218-009",
            projectId: "proj-1",
            status: "in_approval",
            currentApprovalInstanceId: "inst-1",
            project: { id: "proj-1", name: "测试项目", contractingMode: "external_construction_enterprise" },
            items: [
              {
                id: "item-1",
                lineNo: 1,
                paymentSubjectType: "our_company",
                sourceType: "settlement",
                contractId: "c-1",
                contractVersionId: "cv-1",
                settlementId: "s-1",
                contractTypeKeySnapshot: "labor_subcontract",
                contractNameSnapshot: "表内劳务合同",
                payeeNameSnapshot: "乙方A",
                plannedPayerAccountScopeKey: "company:comp-a",
                plannedPayerAccountNameSnapshot: "建工一公司",
                requestedAmountCents: 100000n,
                paymentRequestId: "pr-our-1"
              },
              {
                id: "item-2",
                lineNo: 2,
                paymentSubjectType: "affiliate",
                sourceType: "affiliate_direct_payment",
                contractId: null,
                contractVersionId: null,
                affiliateContractLedgerId: "aff-ledger-1",
                affiliateContractFactId: "aff-fact-1",
                contractTypeKeySnapshot: "general_direct_payment",
                contractNameSnapshot: "表外直付合同",
                payeeNameSnapshot: "乙方B",
                plannedPayerAccountScopeKey: null,
                plannedPayerAccountNameSnapshot: null,
                requestedAmountCents: 80000n,
                paymentMatter: "表外直付事由",
                amountCalculationExplanation: "按合同测算",
                paymentRequestId: "pr-aff-2"
              }
            ]
          }),
          update: jest.fn().mockResolvedValue({})
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "inst-1",
            businessType: "project_fund_plan",
            businessId: "plan-1",
            flowType: "payment_plan.approve",
            status: "in_progress",
            applicantUserId: "u-submitter",
            frozenNodes: [
              {
                name: "董事长/总经理",
                mode: "any",
                roleKeys: ["chairman", "general_manager"],
                approvedRoleKeys: [],
                candidateUserIds: ["u-ch"],
                candidateUserIdsByRole: { chairman: ["u-ch"] },
                protocolVersion: 1,
                executionMode: "parallel",
                paymentPlanParallel: true
              }
            ]
          }),
          update: jest.fn().mockResolvedValue({})
        },
        approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-ch", projectId: null }]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-ch", key: "chairman" }]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        user: {
          findMany: jest.fn().mockResolvedValue([{ id: "u-ch", isActive: true }]),
          findUnique: jest.fn().mockResolvedValue({ id: "u-ch", name: "董事长" })
        },
        companyEntity: {
          findMany: jest.fn().mockResolvedValue([{ id: "comp-a", name: "建工一公司", isActive: true }])
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "c-1",
            projectId: "proj-1",
            name: "表内劳务合同",
            contractTypeKey: "labor_subcontract",
            voidedAt: null
          })
        },
        contractVersion: {
          findFirst: jest.fn().mockResolvedValue({
            id: "cv-1",
            contractId: "c-1",
            status: "effective",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "comp-a"
          })
        },
        contractTakeover: { findFirst: jest.fn().mockResolvedValue(null), findUnique: jest.fn().mockResolvedValue(null) },
        paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue({ id: "ptv-1", status: "effective" }) },
        settlement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "s-1",
            contractId: "c-1",
            status: "effective",
            payableAmountCents: 500000n,
            paidAmountCents: 0n
          })
        },
        projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionAllocation: { findMany: jest.fn().mockResolvedValue([]) },
        projectAffiliateContractFact: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "aff-fact-1",
              ledgerId: "aff-ledger-1",
              projectId: "proj-1",
              entryKind: "original",
              effectDirection: "increase",
              contractType: "general_direct_payment",
              externalContractReference: "表外直付合同",
              counterpartyName: "乙方B",
              affiliateNameSnapshot: "华建施工",
              amountNature: "fixed",
              amountCents: 300000n,
              sourceMode: "direct_record",
              approvalApplicationId: null,
              status: "confirmed"
            }
          ])
        },
        projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
        signedContractSettlement: { findMany: jest.fn().mockResolvedValue([]) },
        projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
        contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue([]),
          update: jest.fn(async (args) => {
            prUpdates.push(args);
            return {};
          })
        },
        approvalActionLog: {
          create: jest.fn().mockResolvedValue({
            id: "log-final",
            approvalInstanceId: "inst-1",
            action: "approve",
            actorUserId: "u-ch",
            approvedRoleKey: "chairman",
            representedUserId: "u-ch",
            signatureFileIdSnapshot: "sig-f1",
            signatureVersionIdSnapshot: "sig-v1",
            signatureSha256Snapshot: validSha256,
            createdAt: new Date()
          })
        },
        $queryRaw: jest.fn().mockImplementation((sqlObj: { strings?: string[] }) => {
          const text = (sqlObj?.strings ?? []).join("");
          if (text.includes('FROM "User"')) return Promise.resolve([{ id: "u-ch", isActive: true, name: "董事长" }]);
          if (text.includes('FROM "HandwrittenSignatureVersion"')) {
            return Promise.resolve([{ id: "sig-v1", fileId: "sig-f1", contentSha256: validSha256 }]);
          }
          if (text.includes('FROM "FileObject"')) {
            return Promise.resolve([{ id: "sig-f1", contentSha256: validSha256, storageStatus: "active" }]);
          }
          return Promise.resolve([]);
        })
      };

      const prisma = {
        $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx))
      };
      const balanceService = {
        listActivePayerAccounts: jest.fn().mockResolvedValue([
          { scopeKey: "company:comp-a", name: "建工一公司", kind: "company", companyEntityId: "comp-a", active: true }
        ]),
        captureInternalAuditBalanceSnapshot: jest.fn().mockResolvedValue({
          balanceVisibility: "full",
          accountBalances: [],
          affiliateFunds: null
        })
      };
      const service = new PaymentPlanService(
        prisma as never,
        { effectiveRoleKeys: jest.fn().mockResolvedValue(["chairman"]) } as never,
        { allocateDaily: jest.fn() } as never,
        { record: jest.fn() } as never,
        { confirmPassword: jest.fn() } as never,
        balanceService as never,
        undefined,
        undefined,
        undefined,
        registeredNotifications as never
      );
      jest.spyOn(service, "detail").mockResolvedValue({} as never);

      await service.approve("plan-1", { comment: "批准" }, "u-ch");

      expect(prUpdates).toEqual([
        {
          where: { id: "pr-our-1" },
          data: { status: "approved_pending_payment", approvedAmountCents: 100000n }
        },
        {
          where: { id: "pr-aff-2" },
          data: { status: "approved_pending_payment", approvedAmountCents: 80000n }
        }
      ]);
      // Cashier notification MUST ONLY be dispatched for our_company (pr-our-1), NEVER affiliate (pr-aff-2)!
      expect(registeredNotifications.dispatchQueued).toHaveBeenCalledTimes(1);
      expect(registeredNotifications.dispatchQueued).toHaveBeenCalledWith("pr-our-1");
    });
  });

  describe("A4 multi-page PDF rendering, zero-balance redaction, child proxy, and merge deduplication", () => {
    it("renders A4 portrait multi-section HTML with separate subtotals and ZERO account/affiliate balances", () => {
      const doc = buildV3DocumentFromRenderInput({
        businessType: "project_fund_plan",
        title: "项目资金计划审批单",
        companyName: "",
        businessCode: "ZJJH-20261218-001",
        applicantName: "李经办",
        summary: [],
        nodes: [{ name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }],
        logs: [
          {
            approvedRoleKey: "chairman",
            name: "王董事长",
            position: "董事长",
            signedAt: "2026-12-18 11:00",
            comment: "同意",
            relationship: "",
            signature: null
          }
        ],
        projectFundPlan: {
          projectName: "星光大厦项目",
          planTitle: "星光大厦 第51周资金计划",
          periodLabel: "按周",
          periodRange: "2026-12-14 ~ 2026-12-20",
          remark: "紧急材料与劳务款",
          hideAffiliateSection: false,
          accountSubtotals: [
            { accountName: "建工一公司", itemCount: 2, plannedAmountText: "300,000.00 元" }
          ],
          ourCompanyTotalText: "300,000.00 元",
          ourCompanyTotalCents: 30000000n,
          ourCompanyItems: [
            {
              lineNo: 1,
              contractName: "钢筋采购合同",
              payeeName: "华钢建材",
              sourceTypeLabel: "已签结算付款",
              plannedPayerAccountName: "建工一公司",
              requestedAmountText: "200,000.00 元",
              paymentMatterOrRemark: "第一批结算"
            },
            {
              lineNo: 2,
              contractName: "混凝土合同",
              payeeName: "蓝天商砼",
              sourceTypeLabel: "合同预付款",
              plannedPayerAccountName: "建工一公司",
              requestedAmountText: "100,000.00 元",
              paymentMatterOrRemark: "备料预付"
            }
          ],
          affiliateTotalText: "50,000.00 元",
          affiliateTotalCents: 5000000n,
          affiliateItems: [
            {
              lineNo: 3,
              contractName: "表外脚手架合同",
              payeeName: "宏达架业",
              sourceTypeLabel: "施工企业通用直接付款",
              plannedPayerAccountName: null,
              requestedAmountText: "50,000.00 元",
              paymentMatterOrRemark: "月度租赁"
            }
          ]
        }
      });

      expect(doc.paper).toBe("A4_PORTRAIT");
      expect(doc.summaryTables).toHaveLength(3);

      const html = buildApprovalFormV3Html(doc);
      expect(html).toContain("板块一 · 我方公司付款明细");
      expect(html).toContain("板块二 · 施工企业付款明细");
      expect(html).toContain("拟出款账户本期计划汇总（不含账户实时余额）");
      expect(html).toContain("300,000.00 元");
      expect(html).toContain("50,000.00 元");
      // Strictly NO real-time balance labels or remaining balance fields!
      expect(html).not.toContain("当前可用余额");
      expect(html).not.toContain("综合净剩余");
      expect(html).not.toContain("施工企业留存资金");
    });

    it("proxies child payment_request approval form availability to parent project_fund_plan and deduplicates batch merge", async () => {
      const pdfA = await PDFDocument.create();
      pdfA.addPage([595, 842]);
      const validPdfBuffer = Buffer.from(await pdfA.save());

      const prisma = {
        paymentRequest: {
          findFirst: jest.fn().mockResolvedValue({ paymentPlanId: "plan-1" })
        },
        user: {
          findUnique: jest.fn().mockResolvedValue({
            id: "u-ch",
            isActive: true,
            name: "王董事长",
            phone: "13900000001"
          })
        }
      };
      const files = {
        assertCanDownloadApprovalFormByBusiness: jest.fn().mockResolvedValue(undefined)
      };
      const audit = { record: jest.fn().mockResolvedValue(undefined) };

      const service = new ApprovalFormService(
        prisma as never,
        files as never,
        audit as never
      );
      jest
        .spyOn(service as unknown as { readRetainedFormAuthorizedOriginal: jest.Mock }, "readRetainedFormAuthorizedOriginal")
        .mockResolvedValue({
          buffer: validPdfBuffer,
          fileName: "ZJJH-20261218-001.pdf",
          approvalInstanceId: "inst-plan-1"
        });

      const merged = await service.mergeRetainedForms(
        [
          { businessType: "payment_request", businessId: "pr-child-1", expectedApprovalInstanceId: "inst-plan-1" },
          { businessType: "payment_request", businessId: "pr-child-2", expectedApprovalInstanceId: "inst-plan-1" }
        ],
        "u-ch"
      );
      const mergedPdf = await PDFDocument.load(merged.buffer);
      // Both child PaymentRequests map to inst-plan-1 -> deduplicated to 1 page!
      expect(mergedPdf.getPageCount()).toBe(1);
      expect(audit.record).toHaveBeenCalledWith(
        prisma,
        expect.objectContaining({
          action: "approval.form.batch_download",
          metadata: { count: 1, approvalInstanceIds: ["inst-plan-1"] }
        })
      );
    });
  });

  describe("FileService download authorization, SMS routing, nav badges, and departure blocking", () => {
    it("allows unsigned chairman and project_manager to download project_fund_plan PDF, denies unrelated employee (403)", async () => {
      const makeTx = (opts: { globalRoles?: string[]; projectRoles?: string[] }) => ({
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "inst-plan-1",
            businessType: "project_fund_plan",
            businessId: "plan-1",
            status: "approved",
            applicantUserId: "u-submitter"
          })
        },
        approvalActionLog: { findFirst: jest.fn().mockResolvedValue(null) }, // NOT signed by actor!
        paymentPlan: {
          findUnique: jest.fn().mockResolvedValue({
            id: "plan-1",
            projectId: "proj-1",
            createdByUserId: "u-submitter",
            submittedByUserId: "u-submitter"
          })
        },
        user: { findUnique: jest.fn().mockResolvedValue({ id: "actor", isActive: true }) },
        position: {
          findMany: jest.fn().mockResolvedValue([
            { id: "p-ch", key: "chairman" },
            { id: "p-pm", key: "project_manager" },
            { id: "p-emp", key: "employee" }
          ])
        },
        userPosition: {
          findMany: jest.fn().mockImplementation(({ where }) => {
            if (where?.projectId === null) {
              return Promise.resolve(
                (opts.globalRoles ?? []).map((key) => ({
                  positionId: key === "chairman" ? "p-ch" : "p-emp",
                  projectId: null
                }))
              );
            }
            return Promise.resolve([]);
          })
        },
        projectMember: {
          findMany: jest.fn().mockResolvedValue(
            (opts.projectRoles ?? []).map((key) => ({ positionKey: key }))
          )
        }
      });

      const makeFileService = (tx: unknown) =>
        new FileService(
          { $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx)) } as never,
          {} as never,
          {} as never
        );

      // Unsigned chairman -> 200 (resolves without throwing)
      await expect(
        makeFileService(makeTx({ globalRoles: ["chairman"] })).assertCanDownloadApprovalFormByBusiness(
          "project_fund_plan",
          "plan-1",
          "u-chairman"
        )
      ).resolves.toBeUndefined();

      // Project manager on this project -> 200
      await expect(
        makeFileService(makeTx({ projectRoles: ["project_manager"] })).assertCanDownloadApprovalFormByBusiness(
          "project_fund_plan",
          "plan-1",
          "u-pm"
        )
      ).resolves.toBeUndefined();

      // Unrelated employee outside project -> 403 ForbiddenException
      await expect(
        makeFileService(makeTx({ globalRoles: [], projectRoles: [] })).assertCanDownloadApprovalFormByBusiness(
          "project_fund_plan",
          "plan-1",
          "u-outsider"
        )
      ).rejects.toThrow(ForbiddenException);
    });

    it("routes project_fund_plan SMS to 'payment' domain, sidebar badges to '/项目资金计划', and blocks departure while in_progress", () => {
      expect(resolveSmsDomainFromBusinessType("project_fund_plan")).toBe("payment");
      expect(inferSmsDomainFromLabel("项目资金计划审批", "/项目资金计划/plan-1", "并联审批")).toBe("payment");

      expect(
        resolveSidebarRouteForWorkItem({
          type: "approval",
          businessType: "project_fund_plan",
          targetPath: "/项目资金计划/plan-1"
        })
      ).toBe("/项目资金计划");

      const reasons = employeeDepartureBlockingReasons(
        "u-md",
        [
          {
            applicantUserId: "u-submitter",
            currentNodeIndex: 0,
            frozenNodes: [
              {
                name: "物资部主管",
                mode: "any",
                roleKeys: ["material_director"],
                approvedRoleKeys: [],
                candidateUserIds: ["u-md"],
                candidateUserIdsByRole: { material_director: ["u-md"] },
                protocolVersion: 1,
                executionMode: "parallel"
              }
            ]
          }
        ],
        [],
        new Date()
      );
      expect(reasons).toContain("仍有当前或未来冻结审批任务，请先完成或在原业务交接");
    });
  });
});
