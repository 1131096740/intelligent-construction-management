import { Prisma } from "@prisma/client";
import { Test } from "@nestjs/testing";
import { ApprovalFormController } from "./approval-form.controller";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { pdfPublicTextItems } from "./approval-pdf-text.test-support";
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { BadRequestException, ForbiddenException, NotFoundException } from "@nestjs/common";
import * as approvalPdfWatermark from "./approval-pdf-watermark";
const { markFormalApprovalPdf } = approvalPdfWatermark;
import {
  buildV3DocumentFromRenderInput
} from "./approval-pdf-v3-mapper";
import { evaluateContractAdvanceWarning } from "../payment/contract-advance-capacity";
import {
  ApprovalFormService,
  buildProjectPaymentApprovalRows,
  pendingSerialApprovalEvidence
} from "./approval-form.service";
import { createHash } from "node:crypto";
import { FileService } from "../file/file.service";

// 有效 1x1 PNG，供签名图嵌入测试（doc.image 需要可解码图片）。
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=",
  "base64"
);

// 构造一个「付款审批已通过」的最小 prisma 桩，覆盖 generateForInstance 用到的查询。
async function fixturePdf() { const pdf = await PDFDocument.create(); pdf.addPage(); return markFormalApprovalPdf(Buffer.from(await pdf.save())); }

function buildPrisma(overrides: Record<string, unknown> = {}) {
  const created = { id: "pdf-1", fileId: "file-1", templateKey: "approval_form", approvalInstanceId: "inst-1" };
  let generationClaim: Record<string, unknown> | null = null;
  const approvalFormGenerationClaim = {
    findUnique: jest.fn().mockImplementation(() => Promise.resolve(generationClaim)),
    create: jest.fn().mockImplementation(({ data }) => {
      generationClaim = {
        ...data,
        uploadedFileId: null,
        pdfDocumentId: null,
        attemptCount: 1,
        safeFailureCode: null,
        createdAt: new Date(),
        updatedAt: new Date()
      };
      return Promise.resolve(generationClaim);
    }),
    update: jest.fn().mockImplementation(({ data }) => {
      if (!generationClaim) return Promise.reject(new Error("claim missing"));
      generationClaim = {
        ...generationClaim,
        ...data,
        attemptCount: typeof data.attemptCount === "object"
          ? Number(generationClaim.attemptCount) + Number(data.attemptCount.increment ?? 0)
          : (data.attemptCount ?? generationClaim.attemptCount),
        updatedAt: new Date()
      };
      return Promise.resolve(generationClaim);
    }),
    updateMany: jest.fn().mockImplementation(({ where, data }) => {
      if (!generationClaim ||
        (where.claimToken !== undefined && generationClaim.claimToken !== where.claimToken) ||
        (where.status !== undefined && generationClaim.status !== where.status)) {
        return Promise.resolve({ count: 0 });
      }
      generationClaim = { ...generationClaim, ...data, updatedAt: new Date() };
      return Promise.resolve({ count: 1 });
    })
  };
  const prisma = {
    created,
    approvalInstance: {
      findUnique: jest.fn().mockResolvedValue({
updatedAt: new Date("2026-06-24T08:30:00Z"),
        id: "inst-1",
        businessType: "payment_request",
        businessId: "pay-1",
        status: "approved",
        applicantUserId: "user-applicant",
        frozenNodes: [{ name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }]
      }),
      findFirst: jest.fn().mockResolvedValue({
updatedAt: new Date("2026-06-24T08:30:00Z"),
        id: "inst-1",
        businessType: "payment_request",
        businessId: "pay-1",
        status: "approved",
        applicantUserId: "user-applicant",
        frozenNodes: [{ name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }]
      })
    },
    pdfDocument: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue(created)
    },
    approvalActionLog: {
      findFirst: jest.fn().mockResolvedValue({ id: "log-1" }),
      findMany: jest.fn().mockResolvedValue([
        {
id: "log-1",
approvedRoleKey: "chairman",
signatureFileIdSnapshot: "sig-1",
signatureVersionIdSnapshot: "signature-version-1",
signatureSha256Snapshot: createHash("sha256").update(PNG_1X1).digest("hex"),
metadata: { approverName: "董事长乙" },
          actorUserId: "user-chair",
          action: "approve",
          comment: "同意付款，注意分期",
          createdAt: new Date("2026-06-24T08:30:00.000Z")
        }
      ])
    },
    paymentRequest: {
      findUnique: jest.fn().mockResolvedValue({
        id: "pay-1",
        projectId: "proj-1",
        code: "PAY-2026-001",
        settlementId: "set-1",
        contractId: "con-1",
        contractVersionId: "version-1",
        requestedAmountCents: 123456n,
        approvedAmountCents: 123456n,
        paidAmountCents: 0n,
        sourceType: "settlement",
        createdAt: new Date("2026-06-24T00:00:00.000Z"),
        dueDate: new Date("2026-07-01T00:00:00.000Z")
      }),
      findMany: jest.fn().mockResolvedValue([{ paidAmountCents: 100000n }])
    },
    project: {
      findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "建工智管试运行项目" })
    },
    settlement: {
      findUnique: jest.fn().mockResolvedValue({
        id: "set-1",
        code: "SET-2026-001",
        periodLabel: "2026-06",
        amountCents: 2000000n,
        payableAmountCents: 1600000n
      }),
      findMany: jest.fn().mockResolvedValue([{ amountCents: 2000000n }])
    },
    contract: {
      findUnique: jest.fn().mockResolvedValue({
        id: "con-1",
        code: "HT-2026-001",
        name: "钢材采购合同",
        counterparty: "某某建筑公司",
        companyEntityName: "四川建工智管建筑工程有限公司"
      })
    },
    contractVersion: {
      findUnique: jest.fn().mockResolvedValue({
        id: "version-1",
        amountCents: 5000000n
      })
    },
    user: {
      findMany: jest.fn().mockResolvedValue([
        { id: "user-applicant", name: "申请人甲", signatureFileId: null },
        { id: "user-chair", name: "董事长乙", signatureFileId: null }
      ]),
      findUnique: jest.fn().mockResolvedValue({ id: "user-chair", name: "董事长乙" })
    },
    userPosition: { findMany: jest.fn().mockResolvedValue([]) },
    projectMember: { findMany: jest.fn().mockResolvedValue([]) },
    position: { findMany: jest.fn().mockResolvedValue([]) },
    approvalFormGenerationClaim,
    ...overrides
  };
  Object.assign(prisma, {
    $queryRaw: (prisma as { $queryRaw?: unknown }).$queryRaw ?? jest.fn().mockResolvedValue([{ id: "inst-1" }]),
    $transaction: (prisma as { $transaction?: unknown }).$transaction ??
      jest.fn(async (callback: (tx: typeof prisma) => unknown) => callback(prisma))
  });
  return prisma;
}

describe("ApprovalFormService", () => {
  it("renders frozen transfer and delegation relationships with names but never internal user IDs", async () => {
    const prisma = buildPrisma({
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "log-transfer",
            actorUserId: "user-chair",
            action: "transfer",
            comment: null,
            metadata: {
              kind: "transfer",
              fromUserId: "user-chair",
              toUserId: "user-agent-a",
              fromRoleKey: "chairman"
            },
            approvedRoleKey: "chairman",
            representedUserId: "user-chair",
            signatureFileIdSnapshot: null,
            signatureSha256Snapshot: null,
            createdAt: new Date("2026-07-18T08:00:00.000Z")
          },
          {
            id: "log-retransfer",
            actorUserId: "user-chair",
            action: "transfer",
            comment: "改派处理人",
            metadata: {
              kind: "transfer",
              fromUserId: "user-chair",
              toUserId: "user-agent-b",
              fromRoleKey: "chairman"
            },
            approvedRoleKey: "chairman",
            representedUserId: "user-chair",
            signatureFileIdSnapshot: null,
            signatureSha256Snapshot: null,
            createdAt: new Date("2026-07-18T08:30:00.000Z")
          },
          {
            id: "log-delegate",
            actorUserId: "user-agent-a",
            action: "delegate",
            comment: null,
            metadata: {
              kind: "delegate",
              fromUserId: "user-chair",
              toUserId: "user-agent-b",
              fromRoleKey: "chairman"
            },
            approvedRoleKey: "chairman",
            representedUserId: "user-chair",
            signatureFileIdSnapshot: null,
            signatureSha256Snapshot: null,
            createdAt: new Date("2026-07-18T09:00:00.000Z")
          },
          {
signatureVersionIdSnapshot: "signature-version-1",
            id: "log-approve",
            actorUserId: "user-agent-b",
            action: "approve",
            comment: "同意",
            metadata: { approverName: "受托人丁", representedName: "董事长乙" },
            approvedRoleKey: "chairman", representedUserId: "user-chair",
            signatureFileIdSnapshot: "sig-1", signatureSha256Snapshot: createHash("sha256").update(PNG_1X1).digest("hex"),
            createdAt: new Date("2026-07-18T10:00:00.000Z")
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "user-applicant", name: "申请人甲" },
          { id: "user-chair", name: "董事长乙" },
          { id: "user-agent-a", name: "受托人丙" },
          { id: "user-agent-b", name: "受托人丁" }
        ]),
        findUnique: jest.fn()
      }
    });
    const service = new ApprovalFormService(prisma as never, { getFileBuffer: jest.fn().mockResolvedValue({ buffer: PNG_1X1 }) } as never) as unknown as {
      buildRenderInput(instance: unknown): Promise<{
        logs: Array<{ action: string; name: string; relationship: string }>;
      }>;
    };

    const rendered = await service.buildRenderInput({
status: "approved",
updatedAt: new Date("2026-06-24T08:30:00Z"),
      id: "inst-1",
      businessType: "payment_request",
      businessId: "pay-1",
      applicantUserId: "user-applicant",
      frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"] }]
    });

    expect(rendered.logs).toEqual([
      expect.objectContaining({
        action: "通过",
        name: "受托人丁",
        relationship: "代批关系：董事长乙 → 受托人丁（董事长）"
      })
    ]);
    expect(JSON.stringify(rendered)).not.toContain("user-chair");
    expect(JSON.stringify(rendered)).not.toContain("user-agent-a");
    expect(JSON.stringify(rendered)).not.toContain("user-agent-b");
  });

  it("uses a neutral compatibility note for historical transfer logs without relationship metadata", async () => {
    const prisma = buildPrisma({
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "log-legacy-transfer",
            actorUserId: "user-chair",
            action: "transfer",
            comment: null,
            metadata: null,
            approvedRoleKey: "chairman",
            representedUserId: "user-chair",
            signatureFileIdSnapshot: null,
            signatureSha256Snapshot: null,
            createdAt: new Date("2026-06-18T08:00:00.000Z")
          }
        ])
      }
    });
    const service = new ApprovalFormService(prisma as never) as unknown as {
      buildRenderInput(instance: unknown): Promise<{
        logs: Array<{ relationship: string }>;
      }>;
    };

    await expect(service.buildRenderInput(await prisma.approvalInstance.findUnique())).rejects.toThrow("有效审批记录不完整");
  });

  it("builds the real company project payment approval form rows", () => {
    const rows = buildProjectPaymentApprovalRows({
      payment: {
        sourceType: "settlement",
        requestedAmountCents: 123456n,
        approvedAmountCents: 120000n,
        createdAt: new Date("2026-06-24T00:00:00.000Z"),
        dueDate: new Date("2026-07-01T00:00:00.000Z")
      },
      applicantName: "申请人甲",
      companyName: "四川建工智管建筑工程有限公司",
      projectName: "建工智管试运行项目",
      contract: {
        code: "HT-2026-001",
        name: "钢材采购合同",
        counterparty: "某某建筑公司"
      },
      settlement: { code: "SET-2026-001", periodLabel: "2026-06" },
      contractAmountCents: 5000000n,
      cumulativeSettledCents: 2000000n,
      cumulativePaidCents: 100000n
    });

    expect(rows.map((row) => row.label)).toEqual([
      "项目名称",
      "申请日期",
      "付款主体",
      "经办人",
      "付款事由",
      "计划付款日期",
      "合同名称",
      "合同编号",
      "付款方式",
      "付款类型",
      "合同金额",
      "累计生效结算金额",
      "累计已付款",
      "发票类型提醒",
      "本次付款金额",
      "收款方名称",
      "开户银行",
      "银行账号",
      "转款手续费",
      "备注"
    ]);
    expect(rows.find((row) => row.label === "本次付款金额")?.value).toBe("1,234.56 元");
    expect(rows.some((row) => row.label === "当前可申请余额")).toBe(false);
    expect(rows.find((row) => row.label === "付款事由")?.value).toBe(
      "2026-06 结算付款（SET-2026-001）"
    );
  });

  it("formats large payment amounts in approval PDF rows without number conversion", () => {
    const rows = buildProjectPaymentApprovalRows({
      payment: {
        sourceType: "settlement",
        requestedAmountCents: 9007199254740993n
      },
      applicantName: "验收经办人",
      companyName: "四川建工智管建筑工程有限公司",
      contractAmountCents: 9007199254740993n,
      cumulativeSettledCents: 2100000001n,
      cumulativePaidCents: 1000000001n,
    });

    expect(rows.find((row) => row.label === "本次付款金额")?.value).toBe(
      "90,071,992,547,409.93 元"
    );
    expect(rows.find((row) => row.label === "合同金额")?.value).toBe(
      "90,071,992,547,409.93 元"
    );
    expect(rows.find((row) => row.label === "累计生效结算金额")?.value).toBe(
      "21,000,000.01 元"
    );
  });

  it("将通用合同冻结阶段直接付款与结算累计付款明确区分", () => {
    const rows = buildProjectPaymentApprovalRows({
      payment: {
        sourceType: "contract_due",
        paymentTermsStageId: "stage-direct-1",
        requestedAmountCents: 300000n
      },
      applicantName: "合同员甲",
      companyName: "四川建工智管建筑工程有限公司",
      contract: { name: "通用服务合同" },
      contractAmountCents: 1000000n,
      cumulativeSettledCents: 800000n,
      paymentTermsStageName: "验收后付款"
    });

    expect(rows.find((row) => row.label === "付款类型")?.value).toBe(
      "合同冻结阶段直接付款"
    );
    expect(rows.find((row) => row.label === "付款事由")?.value).toBe(
      "通用服务合同·验收后付款直接付款"
    );
    expect(rows.find((row) => row.label === "合同冻结付款阶段")?.value).toBe(
      "验收后付款"
    );
    expect(rows.some((row) => row.label === "累计生效结算金额")).toBe(false);
  });

  it("在合同预付款审批表及 V3 PDF 映射中突出展示付款事由、付款约定与超 30% 预警 (#559)", () => {
    const warning = evaluateContractAdvanceWarning({
      contractAmountCents: 100_000_000n,
      existingAdvanceOccupiedCents: 15_000_000n,
      currentRequestAmountCents: 20_000_000n
    });
    const rows = buildProjectPaymentApprovalRows({
      payment: {
        sourceType: "contract_advance",
        requestedAmountCents: 20_000_000n,
        paymentMatter: "第二批钢材备料预付款",
        amountCalculationExplanation: "合同 100 万，首批已付 15 万，本次补付 20 万"
      },
      applicantName: "合同员甲",
      companyName: "四川建工智管建筑工程有限公司",
      contract: { name: "钢筋采购合同", code: "HT-MAT-001", counterparty: "宏达钢材" },
      contractAmountCents: 100_000_000n,
      submittedTextAgreement: "按进度分次支付备料预付款，结算时抵扣",
      advanceWarning: warning,
      cumulativePaidCents: 15_000_000n
    });

    expect(rows.find((row) => row.label === "付款类型")?.value).toBe("合同预付款");
    expect(rows.find((row) => row.label === "付款事由")?.value).toBe("第二批钢材备料预付款");
    expect(rows.find((row) => row.label === "提交时付款约定")?.value).toBe("按进度分次支付备料预付款，结算时抵扣");
    expect(rows.find((row) => row.label === "金额计算说明")?.value).toBe("合同 100 万，首批已付 15 万，本次补付 20 万");
    expect(rows.find((row) => row.label === "预付款预警")?.value).toContain("35.00%");

    const v3Doc = buildV3DocumentFromRenderInput({
      businessType: "payment_request",
      businessCode: "FK-YF-001",
      title: "项目付款审批表",
      summary: rows,
      logs: []
    } as never);
    expect(
      v3Doc.infoFields.find((field) => field.label === "预付款预警")
    ).toMatchObject({
      label: "预付款预警",
      emphasis: "strong",
      spanFull: true
    });
  });

  it.each(["terminated", "new_instance", "changed_signature"])("refuses formal activation when %s arrives during upload", async change => {
    const prisma = buildPrisma();
    const files = {
      getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })),
      uploadPrivateFile: jest.fn(async () => {
        if (change === "terminated") prisma.approvalInstance.findUnique.mockResolvedValue({ id: "inst-1", status: "terminated" });
        if (change === "new_instance") prisma.approvalInstance.findFirst.mockResolvedValue({ id: "new-instance", status: "in_progress" });
        if (change === "changed_signature") prisma.approvalActionLog.findMany.mockResolvedValue([]);
        return { id: "orphan-file" };
      })
    };
    const audit = { record: jest.fn() };
    const service = new ApprovalFormService(prisma as never, files as never, audit as never);
    await expect(service.generateForInstance("inst-1", "user-chair")).rejects.toThrow("审批状态或签批证据已变化");
    expect(prisma.pdfDocument.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("renders an approval-form PDF and archives it as a PdfDocument", async () => {
    const prisma = buildPrisma();
    let uploaded: { buffer: Buffer; sizeBytes: number; originalName: string } | undefined;
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })),
      uploadPrivateFile: jest.fn().mockImplementation((input) => {
        uploaded = input;
        return Promise.resolve({ id: "file-1" });
      })
    };
    const audit = { record: jest.fn() };
    const service = new ApprovalFormService(prisma as never, files as never, audit as never);

    const result = await service.generateForInstance("inst-1", "user-chair");

    expect(result).toBe(prisma.created);
    expect(files.uploadPrivateFile).toHaveBeenCalledTimes(1);
    // 真正渲染出 PDF：以 %PDF 开头、字节数与 sizeBytes 一致、文件名含单号。
    expect(uploaded?.buffer.subarray(0, 5).toString()).toBe("%PDF-");
    expect(uploaded?.sizeBytes).toBe(uploaded?.buffer.length);
    expect(uploaded?.buffer.length).toBeGreaterThan(1000);
    expect(uploaded?.originalName).toBe("项目付款审批表-PAY-2026-001.pdf");
    expect(prisma.pdfDocument.create).toHaveBeenCalledWith({
      data: {
        businessType: "payment_request",
        businessId: "pay-1",
        fileId: "file-1",
        templateKey: "approval_form",
        approvalInstanceId: "inst-1"
      }
    });
    expect(audit.record).toHaveBeenCalled();
  });

  it("refuses a void-only history without a complete approved chain", async () => {
    const prisma = buildPrisma({
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            actorUserId: "user-chair",
            action: "void",
            comment: "重复申请，予以作废",
            createdAt: new Date("2026-07-17T08:30:00.000Z")
          }
        ])
      }
    });
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })),
      uploadPrivateFile: jest.fn().mockResolvedValue({ id: "file-1" })
    };
    const service = new ApprovalFormService(
      prisma as never,
      files as never,
      { record: jest.fn() } as never
    );
    const renderPdf = jest.fn().mockResolvedValue(await fixturePdf());
    (service as unknown as { renderPdf: typeof renderPdf }).renderPdf = renderPdf;

    await expect(service.generateForInstance("inst-1", "user-chair")).rejects.toThrow("有效审批记录不完整");
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
  });

  it("is idempotent: returns the existing form without re-uploading", async () => {
    const prisma = buildPrisma({
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue({ id: "pdf-existing", fileId: "file-x" }),
        create: jest.fn()
      }
    });
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })), uploadPrivateFile: jest.fn() };
    const service = new ApprovalFormService(prisma as never, files as never, { record: jest.fn() } as never);

    const result = await service.generateForInstance("inst-1", "user-chair");

    expect(result).toEqual({ id: "pdf-existing", fileId: "file-x" });
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
  });

  it("并发生成按审批实例串行化，竞争者复用 winner 且只上传一份", async () => {
    const committed = { id: "pdf-winner", fileId: "file-winner", approvalInstanceId: "inst-1" };
    let stored: typeof committed | null = null;
    let queue = Promise.resolve();
    const pdfDocument = {
      findFirst: jest.fn().mockImplementation(() => Promise.resolve(stored)),
      create: jest.fn().mockImplementation(() => {
        stored = committed;
        return Promise.resolve(committed);
      })
    };
    const prisma = buildPrisma({ pdfDocument }) as ReturnType<typeof buildPrisma> & {
      $transaction: jest.Mock;
    };
    prisma.$transaction = jest.fn(async (callback: (tx: typeof prisma) => unknown) => {
      const previous = queue;
      let release!: () => void;
      queue = new Promise<void>((resolve) => { release = resolve; });
      await previous;
      try {
        return await callback(prisma);
      } finally {
        release();
      }
    });
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })),
      uploadPrivateFile: jest.fn().mockResolvedValue({ id: "file-winner" })
    };
    const service = new ApprovalFormService(
      prisma as never,
      files as never,
      { record: jest.fn() } as never
    );

    await expect(Promise.all([
      service.generateForInstance("inst-1", "user-chair"),
      service.generateForInstance("inst-1", "user-chair")
    ])).resolves.toEqual([committed, committed]);
    expect(files.uploadPrivateFile).toHaveBeenCalledTimes(1);
    expect(pdfDocument.create).toHaveBeenCalledTimes(1);
  });

  it("终结失败的 uploaded claim 重试时复用已登记文件，不重复上传", async () => {
    let claim = {
      approvalInstanceId: "inst-1",
      claimToken: "old-token",
      status: "failed",
      claimedAt: new Date(Date.now() - 1_000),
      uploadedFileId: "file-recoverable",
      pdfDocumentId: null,
      attemptCount: 1,
      safeFailureCode: "finalize_retry_required"
    };
    const claimStore = {
      findUnique: jest.fn().mockImplementation(() => Promise.resolve(claim)),
      create: jest.fn(),
      update: jest.fn().mockImplementation(({ data }) => {
        claim = {
          ...claim,
          ...data,
          attemptCount: claim.attemptCount + Number(data.attemptCount?.increment ?? 0)
        };
        return Promise.resolve(claim);
      }),
      updateMany: jest.fn().mockImplementation(({ where, data }) => {
        if (where.claimToken && where.claimToken !== claim.claimToken) {
          return Promise.resolve({ count: 0 });
        }
        claim = { ...claim, ...data };
        return Promise.resolve({ count: 1 });
      })
    };
    const prisma = buildPrisma({ approvalFormGenerationClaim: claimStore });
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })), uploadPrivateFile: jest.fn() };
    const service = new ApprovalFormService(
      prisma as never,
      files as never,
      { record: jest.fn() } as never
    );

    await expect(service.generateForInstance("inst-1", "user-chair"))
      .resolves.toMatchObject({ id: "pdf-1", fileId: "file-1" });
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
    expect(claim.status).toBe("completed");
    expect(claim.uploadedFileId).toBe("file-recoverable");
  });

  it("超时 pending claim 可被新 token 接管并完成，且只上传一份", async () => {
    let claim = {
      approvalInstanceId: "inst-1",
      claimToken: "stale-token",
      status: "pending",
      claimedAt: new Date(Date.now() - 180_000),
      uploadedFileId: null as string | null,
      pdfDocumentId: null as string | null,
      attemptCount: 1,
      safeFailureCode: null as string | null
    };
    const claimStore = {
      findUnique: jest.fn().mockImplementation(() => Promise.resolve(claim)),
      create: jest.fn(),
      update: jest.fn().mockImplementation(({ data }) => {
        claim = {
          ...claim,
          ...data,
          attemptCount: claim.attemptCount + Number(data.attemptCount?.increment ?? 0)
        };
        return Promise.resolve(claim);
      }),
      updateMany: jest.fn().mockImplementation(({ where, data }) => {
        if (where.claimToken && where.claimToken !== claim.claimToken) {
          return Promise.resolve({ count: 0 });
        }
        claim = { ...claim, ...data };
        return Promise.resolve({ count: 1 });
      })
    };
    const prisma = buildPrisma({ approvalFormGenerationClaim: claimStore });
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })), uploadPrivateFile: jest.fn().mockResolvedValue({ id: "file-new" }) };
    const service = new ApprovalFormService(
      prisma as never,
      files as never,
      { record: jest.fn() } as never
    );

    await expect(service.generateForInstance("inst-1", "user-chair"))
      .resolves.toMatchObject({ id: "pdf-1" });
    expect(files.uploadPrivateFile).toHaveBeenCalledTimes(1);
    expect(claim.claimToken).not.toBe("stale-token");
    expect(claim.attemptCount).toBe(2);
    expect(claim.status).toBe("completed");
  });

  it("embeds an approver signature image when the user has one", async () => {
    const prisma = buildPrisma({
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([{
signatureVersionIdSnapshot: "signature-version-1",
metadata: { approverName: "董事长乙" },
          id: "log-1",
          actorUserId: "user-chair",
          action: "approve",
          comment: "同意付款，注意分期",
          approvedRoleKey: "chairman",
          signatureFileIdSnapshot: "sig-1",
          signatureSha256Snapshot: createHash("sha256").update(PNG_1X1).digest("hex"),
          representedUserId: "user-chair",
          createdAt: new Date("2026-06-24T08:30:00.000Z")
        }])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "user-applicant", name: "申请人甲", signatureFileId: null },
          { id: "user-chair", name: "董事长乙", signatureFileId: "sig-1" }
        ])
      }
    });
    let uploaded: { buffer: Buffer } | undefined;
    const files = {
      uploadPrivateFile: jest.fn().mockImplementation((input) => {
        uploaded = input;
        return Promise.resolve({ id: "file-1" });
      }),
      getFileBuffer: jest.fn().mockResolvedValue({
        file: { id: "sig-1" },
        buffer: PNG_1X1
      })
    };
    const service = new ApprovalFormService(prisma as never, files as never, { record: jest.fn() } as never);

    await service.generateForInstance("inst-1", "user-chair");

    expect(files.getFileBuffer).toHaveBeenCalledWith("sig-1");
    expect(uploaded?.buffer.subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("does not persist an approval form when a frozen signature cannot be read", async () => {
    const prisma = buildPrisma({
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([{
signatureVersionIdSnapshot: "signature-version-1",
metadata: { approverName: "董事长乙" },
          id: "log-1",
          actorUserId: "user-chair",
          action: "approve",
          approvedRoleKey: "chairman",
          signatureFileIdSnapshot: "sig-1",
          signatureSha256Snapshot: "a".repeat(64),
          createdAt: new Date("2026-06-24T08:30:00.000Z")
        }])
      }
    });
    const files = {
      uploadPrivateFile: jest.fn(),
      getFileBuffer: jest.fn().mockRejectedValue(new Error("COS temporarily unavailable"))
    };
    const service = new ApprovalFormService(
      prisma as never,
      files as never,
      { record: jest.fn() } as never
    );

    await expect(service.generateForInstance("inst-1", "user-chair"))
      .rejects.toThrow("COS temporarily unavailable");
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
    expect(prisma.pdfDocument.create).not.toHaveBeenCalled();
  });

  it("does not backfill a historical approval from the user's current signature", async () => {
    const prisma = buildPrisma({
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([{
          id: "legacy-log-1",
          actorUserId: "user-chair",
          action: "approve",
          comment: "历史审批",
          approvedRoleKey: null,
          signatureFileIdSnapshot: null,
          createdAt: new Date("2026-06-24T08:30:00.000Z")
        }])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "user-applicant", name: "申请人甲", signatureFileId: null },
          { id: "user-chair", name: "董事长乙", signatureFileId: "current-signature" }
        ])
      }
    });
    const files = {
      uploadPrivateFile: jest.fn().mockResolvedValue({ id: "file-1" }),
      getFileBuffer: jest.fn()
    };
    const service = new ApprovalFormService(prisma as never, files as never, { record: jest.fn() } as never);

    await expect(service.generateForInstance("inst-1", "user-chair")).rejects.toThrow("审批记录与冻结节点不一致");
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();

    expect(files.getFileBuffer).not.toHaveBeenCalled();
  });

  it("renders a contract advance approval form without querying a null settlement", async () => {
    const settlement = {
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([])
    };
    const prisma = buildPrisma({
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pay-advance-1",
          projectId: "proj-1",
          code: "PAY-YF-2026-001",
          sourceType: "contract_advance",
          settlementId: null,
          contractId: "con-1",
          contractVersionId: "version-1",
          requestedAmountCents: 10000000n,
          approvedAmountCents: 10000000n,
          paidAmountCents: 0n,
          createdAt: new Date("2026-06-24T00:00:00.000Z"),
          dueDate: null
        }),
        findMany: jest.fn().mockResolvedValue([])
      },
      settlement,
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "con-1",
          code: "HT-2026-009",
          name: "幕墙分包合同",
          counterparty: "某某建筑公司"
        })
      }
    });
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })),
      uploadPrivateFile: jest.fn().mockResolvedValue({ id: "file-1" })
    };
    const service = new ApprovalFormService(prisma as never, files as never, { record: jest.fn() } as never);

    await service.generateForInstance("inst-1", "user-chair");

    expect(settlement.findUnique).not.toHaveBeenCalled();
    expect(files.uploadPrivateFile).toHaveBeenCalledTimes(1);
  });

  it("renderForDownload stamps a per-downloader watermark and audits the download", async () => {
    const prisma = buildPrisma({
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue({ id: "pdf-1", fileId: "file-1" }),
        create: jest.fn()
      }
    });
    const files = {
      uploadPrivateFile: jest.fn(),
      getFileBuffer: jest.fn(async (id: string) => ({ file: {id}, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })),
      assertCanDownloadApprovalFormByBusiness: jest.fn().mockResolvedValue(undefined),
      assertApprovalFormArchiveAnchor: jest.fn().mockResolvedValue(undefined)
    };
    const audit = { record: jest.fn() };
    const auth = { confirmPassword: jest.fn().mockResolvedValue({ ok: true }) };
    const service = new ApprovalFormService(
      prisma as never,
      files as never,
      audit as never,
      auth as never
    );

    const result = await service.renderForDownload(
      "payment_request",
      "pay-1",
      "user-chair",
      "current-password",
      "付款审批复核"
    );

    expect(auth.confirmPassword).toHaveBeenCalledWith("user-chair", "current-password");
    expect(files.assertApprovalFormArchiveAnchor).toHaveBeenCalledWith({
      pdfDocumentId: "pdf-1",
      fileId: "file-1",
      businessType: "payment_request",
      businessId: "pay-1",
      approvalInstanceId: null
    });
    expect(result.buffer.subarray(0, 5).toString()).toBe("%PDF-");
    expect(result.fileName).toBe("项目付款审批表-PAY-2026-001.pdf");
    expect(audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "approval.form.download",
        actorUserId: "user-chair",
        metadata: expect.objectContaining({ downloadReason: "付款审批复核" })
      })
    );
  });

  it.each(["project_expense_request"])(
    "only downloads a stored signed archive for authorized historical %s employee loans",
    async (businessType) => {
    const instance = { id: "inst-1", businessType, businessId: "claim-1", status: "approved",
      applicantUserId: "user-applicant", updatedAt: new Date("2026-06-24T08:30:00Z"),
      frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"] }] };
    const claim = { id: "claim-1", code: "JK-001", claimType: "loan", status: "approved_pending_disbursement",
      projectId: "proj-1", applicantNameSnapshot: "原经办人", companyEntityNameSnapshot: "建工公司", reason: "历史借款",
      requestedAmountCents: 100n, loanOffsetAmountCents: 0n, companyPayableAmountCents: 0n, fundedAmountCents: 0n };
    const projectExpense = {
      ...claim, expenseType: "loan_reserve", expenseSubtype: "employee_loan",
      paymentSubject: "项目借款", approvedAmountCents: 100n
    };
    const prisma = buildPrisma({
      approvalInstance: { findFirst: jest.fn(async () => instance), findUnique: jest.fn(async () => instance), findMany: jest.fn(async () => [instance]) },
      user: { findUnique: jest.fn(async () => ({ id: "user-chair", isActive: true, name: "董事长乙" })),
        findMany: jest.fn(async () => [{ id: "user-chair", name: "董事长乙" }]) },
      expenseClaim: { findUnique: jest.fn(async () => claim) },
      project: {
        findUnique: jest.fn(async () => ({ name: "项目" })),
        findUniqueOrThrow: jest.fn(async () => ({ name: "项目" }))
      },
      projectExpenseRequest: {
        findUnique: jest.fn(async () => projectExpense),
        findUniqueOrThrow: jest.fn(async () => projectExpense)
      },
      expenseClaimLine: { findMany: jest.fn(async () => []) }
    });
    const files = {
      assertCanDownloadApprovalFormByBusiness: jest.fn(async (_type: string, _id: string, actor: string) => {
        if (actor === "stranger") throw new NotFoundException("审批单不存在或无权查看");
      }),
      assertApprovalFormArchiveAnchor: jest.fn(),
      uploadPrivateFile: jest.fn(),
      getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id === "sig-1" ? PNG_1X1 : await fixturePdf() }))
    };
    const audit = { record: jest.fn() };
    const auth = { confirmPassword: jest.fn() };
    const service = new ApprovalFormService(prisma as never, files as never, audit as never, auth as never);

    await expect(service.renderForDownload(businessType, "claim-1", "stranger", "password", "核对历史"))
      .rejects.toMatchObject({ status: 404 });
    await expect(service.renderForDownload(businessType, "claim-1", "user-chair", "password", "核对历史"))
      .rejects.toMatchObject({ status: 410 });
    await expect(service.downloadAvailability(businessType, "claim-1", "user-chair"))
      .resolves.toEqual({ available: false });
    await expect(service.listForDownload("user-chair")).resolves.toMatchObject({ items: [{ businessId: "claim-1", available: false }] });
    expect(prisma.approvalFormGenerationClaim.create).not.toHaveBeenCalled();
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();

    prisma.pdfDocument.findFirst.mockResolvedValue(prisma.created);
    await expect(service.downloadAvailability(businessType, "claim-1", "user-chair")).resolves.toEqual({ available: true });
    await expect(service.listForDownload("user-chair")).resolves.toMatchObject({ items: [{ businessId: "claim-1", available: true }] });
    const download = await service.renderForDownload(businessType, "claim-1", "user-chair", "password", "核对历史");
    expect(download.buffer.subarray(0, 5).toString()).toBe("%PDF-");
    expect(files.assertApprovalFormArchiveAnchor).toHaveBeenCalledWith({
      pdfDocumentId: prisma.created.id, fileId: prisma.created.fileId, businessType,
      businessId: "claim-1", approvalInstanceId: instance.id
    });
    expect(audit.record).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(prisma, expect.objectContaining({
      action: "approval.form.download", actorUserId: "user-chair", metadata: expect.objectContaining({ downloadReason: "核对历史" })
    }));
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
    expect(prisma.pdfDocument.create).not.toHaveBeenCalled();
  });

  it.each([
    ["bank_transaction", "outflow", true],
    ["bank_transaction", "inflow", false],
    ["reversal", "inflow", false],
    ["reversal", "outflow", false]
  ])("preserves exact V7 archives and only stops lazy initial wage archive generation (%s, %s)", async (executionKind, direction, retired) => {
    const businessType = "fund_execution_case";
    const businessId = "case-key";
    const actor = "user-chair";
    const instance = {
      id: "inst-1", businessType, businessId, status: "approved", applicantUserId: "user-applicant",
      updatedAt: new Date("2026-08-31T08:00:00Z"), frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"] }]
    };
    const findCase = jest.fn().mockResolvedValue({ fundExecutionId: "execution", reason: "按原记录核对" });
    const readExecution = jest.fn().mockResolvedValue({
      executionKind, direction, amountCents: 100n, occurredAt: new Date("2026-08-31T07:00:00Z")
    });
    const prisma = buildPrisma({
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(instance), findUnique: jest.fn().mockResolvedValue(instance),
        findMany: jest.fn().mockResolvedValue([instance]) },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: actor, name: "董事长乙", isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: actor, name: "董事长乙" }])
      },
      fundExecutionCase: { findFirst: findCase, findFirstOrThrow: findCase },
      fundExecution: { findUnique: readExecution, findUniqueOrThrow: readExecution }
    });
    const files = {
      assertCanDownloadApprovalFormByBusiness: jest.fn(async (_type: string, _id: string, user: string) => {
        if (user === "stranger") throw new NotFoundException("审批单不存在或无权查看");
      }),
      assertApprovalFormArchiveAnchor: jest.fn(),
      uploadPrivateFile: jest.fn().mockResolvedValue({ id: "file-1" }),
      getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id === "sig-1" ? PNG_1X1 : await fixturePdf() }))
    };
    const audit = { record: jest.fn() };
    const auth = { confirmPassword: jest.fn() };
    const service = new ApprovalFormService(prisma as never, files as never, audit as never, auth as never);
    await expect(service.downloadAvailability(businessType, businessId, actor)).resolves.toEqual({ available: !retired });
    if (!retired) {
      await expect(service.getOrCreateByBusiness(businessType, businessId, actor)).resolves.toEqual(prisma.created);
      expect(files.uploadPrivateFile).toHaveBeenCalledTimes(1);
      return;
    }

    await expect(service.renderForDownload(businessType, businessId, "stranger", "password", "核对历史"))
      .rejects.toMatchObject({ status: 404 });
    await expect(service.renderForDownload(businessType, businessId, actor, "password", "核对历史"))
      .rejects.toMatchObject({ status: 410 });
    await expect(service.listForDownload(actor)).resolves.toMatchObject({
      items: [{ businessId, available: false, unavailableReason: "历史工资出款缺少归档审批单，已停止补生成" }]
    });
    expect(findCase).toHaveBeenCalledWith(expect.objectContaining({
      where: { caseKey: businessId, approvalInstanceId: instance.id }
    }));
    expect(prisma.approvalFormGenerationClaim.create).not.toHaveBeenCalled();
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();

    prisma.pdfDocument.findFirst.mockResolvedValue(prisma.created);
    await expect(service.downloadAvailability(businessType, businessId, actor)).resolves.toEqual({ available: true });
    const downloaded = await service.renderForDownload(businessType, businessId, actor, "password", "核对历史");
    expect(downloaded.buffer.subarray(0, 5).toString()).toBe("%PDF-");
    expect(files.assertApprovalFormArchiveAnchor).toHaveBeenCalledWith({
      pdfDocumentId: prisma.created.id, fileId: prisma.created.fileId, businessType, businessId, approvalInstanceId: instance.id
    });
    expect(audit.record).toHaveBeenCalledWith(prisma, expect.objectContaining({
      action: "approval.form.download", actorUserId: actor, businessId
    }));
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
    expect(prisma.pdfDocument.create).not.toHaveBeenCalled();
  });

  it("合同审批单下载必须先通过业务 ACL，拒绝时不触发惰性生成", async () => {
    const prisma = buildPrisma({
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn()
      }
    });
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })),
      assertCanDownloadContractApprovalForm: jest.fn()
        .mockRejectedValue(new Error("当前账号无权下载该合同审批单")),
      assertApprovalFormArchiveAnchor: jest.fn(),
      uploadPrivateFile: jest.fn()
    };
    const auth = { confirmPassword: jest.fn().mockResolvedValue({ ok: true }) };
    const service = new ApprovalFormService(
      prisma as never,
      files as never,
      { record: jest.fn() } as never,
      auth as never
    );

    await expect(service.renderForDownload(
      "contract_version",
      "version-1",
      "outsider-1",
      "current-password",
      "合同审批复核"
    )).rejects.toThrow("当前账号无权下载该合同审批单");

    expect(files.assertCanDownloadContractApprovalForm).toHaveBeenCalledWith(
      "version-1",
      "outsider-1"
    );
    expect(prisma.pdfDocument.findFirst).not.toHaveBeenCalled();
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
    expect(files.assertApprovalFormArchiveAnchor).not.toHaveBeenCalled();
  });

  it("合同审批单专用端点通过业务 ACL 与归档锚点后仍返回动态水印文件", async () => {
    const archivedBuffer = await fixturePdf();
    const approvedAt = new Date("2026-08-01T08:00:00.000Z");
    const versionUpdatedAt = new Date("2026-08-01T08:01:00.000Z");
    const latestApproval = {
      id: "approval-current",
      businessType: "contract_version",
      businessId: "version-1",
      status: "approved",
      applicantUserId: "contract-owner-1",
      frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"] }],
      updatedAt: approvedAt
    };
    const prisma = {
 approvalActionLog: { findFirst: jest.fn().mockResolvedValue({id: "log-1"}) },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(latestApproval),
        findUnique: jest.fn().mockResolvedValue(latestApproval)
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          status: "approved_pending_seal",
          draftRevision: 6,
          updatedAt: versionUpdatedAt
        })
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ name: "合同经办人" })
      },
      pdfDocument: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pdf-current",
          fileId: "file-current",
          templateKey: "approval_form",
          businessType: "contract_version",
          businessId: "version-1",
          approvalInstanceId: "approval-current"
        })
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-current",
          objectKey: "generated/file-current.pdf",
          storageStatus: "active",
          contentSha256: createHash("sha256").update(archivedBuffer).digest("hex")
        })
      },
      approvalFormGenerationClaim: {
        findUnique: jest.fn().mockResolvedValue({
          status: "completed",
          uploadedFileId: "file-current",
          pdfDocumentId: "pdf-current"
        })
      }
    };
    const audit = { record: jest.fn() };
    const storage = { read: jest.fn().mockResolvedValue(archivedBuffer) };
    const files = new FileService(prisma as never, audit as never, storage as never);
    jest.spyOn(files, "assertCanDownloadContractApprovalForm").mockResolvedValue(undefined);
    const archiveAnchor = jest.spyOn(files, "assertApprovalFormArchiveAnchor");
    const service = new ApprovalFormService(
      prisma as never,
      files as never,
      audit as never,
      { confirmPassword: jest.fn().mockResolvedValue({ ok: true }) } as never
    );
    jest.spyOn(service, "getOrCreateByBusiness").mockResolvedValue({
      id: "pdf-current",
      fileId: "file-current",
      approvalInstanceId: "approval-current"
    } as never);
    const internal = service as unknown as {
      buildRenderInput: jest.Mock;
      renderPdf: jest.Mock;
    };
    internal.buildRenderInput = jest.fn().mockResolvedValue({
      title: "合同审批单",
      companyName: "建工智管",
      businessCode: "HT-2026-001",
      applicantName: "合同经办人",
      summary: [],
      nodes: [],
      logs: []
    });
    internal.renderPdf = jest.fn().mockResolvedValue(await fixturePdf());

    const result = await service.renderForDownload(
      "contract_version",
      "version-1",
      "contract-owner-1",
      "current-password",
      "合同审批复核"
    );

    expect((await PDFDocument.load(result.buffer)).getPageCount()).toBeGreaterThan(0);
    expect(archiveAnchor).toHaveBeenCalledWith({
      pdfDocumentId: "pdf-current",
      fileId: "file-current",
      businessType: "contract_version",
      businessId: "version-1",
      approvalInstanceId: "approval-current"
    });
    expect(storage.read).toHaveBeenCalledWith("generated/file-current.pdf");
    expect(audit.record).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        action: "approval.form.download",
        businessType: "contract_version",
        businessId: "version-1"
      })
    );
  });

  it("合同审批单重渲染期间状态漂移时拒绝返回旧签名与新内容", async () => {
    const approvedAt = new Date("2026-08-01T08:00:00.000Z");
    const versionUpdatedAt = new Date("2026-08-01T08:01:00.000Z");
    const latestApproval = {
      id: "approval-current",
      businessType: "contract_version",
      businessId: "version-1",
      status: "approved",
      applicantUserId: "contract-owner-1",
      frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"] }],
      updatedAt: approvedAt
    };
    const prisma = {
 approvalActionLog: { findFirst: jest.fn().mockResolvedValue({id: "log-1"}) },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(latestApproval),
        findUnique: jest.fn().mockResolvedValue(latestApproval)
      },
      contractVersion: {
        findUnique: jest.fn()
          .mockResolvedValueOnce({
            status: "approved_pending_seal",
            draftRevision: 4,
            updatedAt: versionUpdatedAt
          })
          .mockResolvedValueOnce({
            status: "draft",
            draftRevision: 5,
            updatedAt: new Date("2026-08-01T08:02:00.000Z")
          })
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ name: "合同经办人" })
      }
    };
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })),
      assertCanDownloadContractApprovalForm: jest.fn().mockResolvedValue(undefined),
      assertApprovalFormArchiveAnchor: jest.fn().mockResolvedValue(undefined)
    };
    const audit = { record: jest.fn() };
    const auth = { confirmPassword: jest.fn().mockResolvedValue({ ok: true }) };
    const service = new ApprovalFormService(
      prisma as never,
      files as never,
      audit as never,
      auth as never
    );
    jest.spyOn(service, "getOrCreateByBusiness").mockResolvedValue({
      fileId: "approval-file-1",
      approvalInstanceId: "approval-current"
    } as never);
    const internal = service as unknown as {
      buildRenderInput: jest.Mock;
      renderPdf: jest.Mock;
    };
    internal.buildRenderInput = jest.fn().mockResolvedValue({
      title: "合同审批单",
      companyName: "建工智管",
      businessCode: "HT-2026-001",
      applicantName: "合同经办人",
      summary: [],
      nodes: [],
      logs: []
    });
    internal.renderPdf = jest.fn().mockResolvedValue(await fixturePdf());

    await expect(service.renderForDownload(
      "contract_version",
      "version-1",
      "contract-owner-1",
      "current-password",
      "合同审批复核"
    )).rejects.toThrow("合同审批状态已变化，请刷新后重新下载");

    expect(internal.renderPdf).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("合同新一轮审批完成时不把旧 PDF 实例的签名绑定到新轮次内容", async () => {
    const latestApproval = {
      id: "new-approved",
      businessType: "contract_version",
      businessId: "version-1",
      status: "approved",
      applicantUserId: "contract-owner-1",
      frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"] }],
      updatedAt: new Date("2026-08-01T08:03:00.000Z")
    };
    const prisma = {
 approvalActionLog: { findFirst: jest.fn().mockResolvedValue({id: "log-1"}) },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(latestApproval),
        findUnique: jest.fn().mockResolvedValue({
          ...latestApproval,
          id: "old-approved"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          status: "approved_pending_seal",
          draftRevision: 6,
          updatedAt: new Date("2026-08-01T08:04:00.000Z")
        })
      },
      user: { findUnique: jest.fn() }
    };
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })),
      assertCanDownloadContractApprovalForm: jest.fn().mockResolvedValue(undefined),
      assertApprovalFormArchiveAnchor: jest.fn().mockResolvedValue(undefined)
    };
    const service = new ApprovalFormService(
      prisma as never,
      files as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn().mockResolvedValue({ ok: true }) } as never
    );
    jest.spyOn(service, "getOrCreateByBusiness").mockResolvedValue({
      fileId: "old-file",
      approvalInstanceId: "old-approved"
    } as never);
    const internal = service as unknown as {
      buildRenderInput: jest.Mock;
      renderPdf: jest.Mock;
    };
    internal.buildRenderInput = jest.fn();
    internal.renderPdf = jest.fn();

    await expect(service.renderForDownload(
      "contract_version",
      "version-1",
      "contract-owner-1",
      "current-password",
      "合同审批复核"
    )).rejects.toThrow("合同审批状态已变化，请刷新后重新下载");

    expect(internal.buildRenderInput).not.toHaveBeenCalled();
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("合同审批单生成期间状态漂移时不归档已上传文件", async () => {
    const approvedAt = new Date("2026-08-01T08:00:00.000Z");
    const latestApproval = {
      id: "approval-current",
      businessType: "contract_version",
      businessId: "version-1",
      status: "approved",
      applicantUserId: "contract-owner-1",
      frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"] }],
      updatedAt: approvedAt
    };
    const pdfDocument = {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn()
    };
    const prisma = buildPrisma({
      approvalInstance: {
        findUnique: jest.fn().mockResolvedValue(latestApproval),
        findFirst: jest.fn().mockResolvedValue(latestApproval)
      },
      contractVersion: {
        findUnique: jest.fn()
          .mockResolvedValueOnce({
            status: "approved_pending_seal",
            draftRevision: 4,
            updatedAt: new Date("2026-08-01T08:01:00.000Z")
          })
          .mockResolvedValueOnce({
            status: "draft",
            draftRevision: 5,
            updatedAt: new Date("2026-08-01T08:02:00.000Z")
          })
      },
      pdfDocument
    });
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })),
      uploadPrivateFile: jest.fn().mockResolvedValue({ id: "uploaded-unassociated" })
    };
    const audit = { record: jest.fn() };
    const service = new ApprovalFormService(
      prisma as never,
      files as never,
      audit as never
    );
    const internal = service as unknown as {
      buildRenderInput: jest.Mock;
      renderPdf: jest.Mock;
    };
    internal.buildRenderInput = jest.fn().mockResolvedValue({
      title: "合同审批单",
      companyName: "建工智管",
      businessCode: "HT-2026-001",
      applicantName: "合同经办人",
      summary: [],
      nodes: [],
      logs: []
    });
    internal.renderPdf = jest.fn().mockResolvedValue(await fixturePdf());

    await expect(service.generateForInstance(
      "approval-current",
      "contract-owner-1"
    )).rejects.toThrow("合同审批状态已变化，请刷新后重试");

    expect(files.uploadPrivateFile).toHaveBeenCalledTimes(1);
    expect(pdfDocument.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("非合同审批单下载必须先通过业务 ACL，拒绝时不触发惰性生成", async () => {
    const prisma = buildPrisma({
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn()
      }
    });
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })),
      assertCanDownloadApprovalFormByBusiness: jest.fn()
        .mockRejectedValue(new Error("当前账号无权下载该审批单")),
      assertApprovalFormArchiveAnchor: jest.fn(),
      uploadPrivateFile: jest.fn()
    };
    const auth = { confirmPassword: jest.fn().mockResolvedValue({ ok: true }) };
    const service = new ApprovalFormService(
      prisma as never,
      files as never,
      { record: jest.fn() } as never,
      auth as never
    );

    await expect(service.renderForDownload(
      "payment_request",
      "pay-1",
      "outsider-1",
      "current-password",
      "付款审批复核"
    )).rejects.toThrow("当前账号无权下载该审批单");

    expect(files.assertCanDownloadApprovalFormByBusiness).toHaveBeenCalledWith(
      "payment_request",
      "pay-1",
      "outsider-1"
    );
    expect(prisma.pdfDocument.findFirst).not.toHaveBeenCalled();
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
    expect(files.assertApprovalFormArchiveAnchor).not.toHaveBeenCalled();
  });

  it("authorizes a Spot business before attempting any PDF repair write", async () => {
    const prisma = buildPrisma();
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })),
      uploadPrivateFile: jest.fn(),
      assertApprovalFormArchiveAnchor: jest.fn()
    };
    const auth = { confirmPassword: jest.fn().mockResolvedValue({ ok: true }) };
    const spotAccess = {
      resolveBusinessDownloadAccess: jest.fn().mockResolvedValue("denied")
    };
    const service = new ApprovalFormService(
      prisma as never,
      files as never,
      { record: jest.fn() } as never,
      auth as never,
      spotAccess as never
    );
    const repair = jest.spyOn(service, "getOrCreateByBusiness");

    await expect(
      service.renderForDownload(
        "spot_procurement_version",
        "version-1",
        "unrelated-user",
        "current-password",
        "采购审批复核"
      )
    ).rejects.toThrow("当前账号无权下载该零星采购审批单");

    // 收紧后未获授权用户直接被拒止，不再在鉴权前执行 bcrypt 验密
    expect(auth.confirmPassword).not.toHaveBeenCalled();
    expect(spotAccess.resolveBusinessDownloadAccess).toHaveBeenCalledWith(
      "spot_procurement_version",
      "version-1",
      "unrelated-user"
    );
    expect(repair).not.toHaveBeenCalled();
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
    expect(files.assertApprovalFormArchiveAnchor).not.toHaveBeenCalled();
  });

  it.each([
    "spot_procurement_approval_original_v1",
    "approval_form"
  ])("零采审批单专用端点通过 %s 真实归档锚点后返回动态水印文件", async (
    templateKey
  ) => {
    const archivedBuffer = await fixturePdf();
    const approvalInstance = {
      id: "spot-approval-1",
      businessType: "spot_procurement_version",
      businessId: "spot-version-1",
      updatedAt: new Date("2026-06-24T08:30:00Z"),
      status: "approved"
    };
    const generationClaimLookup = jest.fn();
    const prisma = {
 approvalActionLog: { findFirst: jest.fn().mockResolvedValue({id: "log-1"}) },
      pdfDocument: {
        findUnique: jest.fn().mockResolvedValue({
          id: "spot-pdf-1",
          fileId: "spot-file-1",
          templateKey,
          businessType: "spot_procurement_version",
          businessId: "spot-version-1",
          approvalInstanceId: null
        })
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "spot-file-1",
          objectKey: "generated/spot-file-1.pdf",
          storageStatus: "active",
          contentSha256: createHash("sha256").update(archivedBuffer).digest("hex")
        })
      },
      approvalFormGenerationClaim: {
        findUnique: generationClaimLookup
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(approvalInstance),
        findUnique: jest.fn().mockResolvedValue(approvalInstance)
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ name: "物资经办人" })
      }
    };
    const audit = { record: jest.fn() };
    const storage = { read: jest.fn().mockResolvedValue(archivedBuffer) };
    const files = new FileService(prisma as never, audit as never, storage as never);
    const archiveAnchor = jest.spyOn(files, "assertApprovalFormArchiveAnchor");
    const auth = { confirmPassword: jest.fn().mockResolvedValue({ ok: true }) };
    const spotAccess = {
      resolveBusinessDownloadAccess: jest.fn().mockResolvedValue("allowed")
    };
    const service = new ApprovalFormService(
      prisma as never,
      files,
      audit as never,
      auth as never,
      spotAccess as never
    );
    jest.spyOn(service, "getOrCreateByBusiness").mockResolvedValue({
      id: "spot-pdf-1",
      fileId: "spot-file-1",
      approvalInstanceId: null
    } as never);
    (service as unknown as { buildRenderInput: jest.Mock }).buildRenderInput = jest.fn().mockResolvedValue({
      businessType: "spot_procurement_version", title: "零星材料采购申请单", businessCode: "LXCG-2026-001", logs: []
    });
    (service as unknown as {
      buildSpotProcurementApprovalFormInput: jest.Mock;
    }).buildSpotProcurementApprovalFormInput = jest.fn().mockResolvedValue({
      kind: "application",
      projectName: "昆明项目",
      procurementCode: "LXCG-2026-001",
      applicationDepartment: "项目部",
      applicationName: "张三",
      purchaserDepartment: "物资部",
      purchaserName: "李四",
      requestedArrivalAt: new Date("2026-08-02T00:00:00.000Z"),
      reason: "现场零星材料",
      lines: [],
      signatures: {
        materialDirector: { name: null, signedAt: null, signature: null },
        projectManager: { name: null, signedAt: null, signature: null }
      },
      watermark: ["建工智管", "下载人：物资经办人"]
    });

    const result = await service.renderForDownload(
      "spot_procurement_version",
      "spot-version-1",
      "material-handler-1",
      "current-password",
      "零采审批复核"
    );

    expect(result.buffer.subarray(0, 5).toString()).toBe("%PDF-");
    expect(archiveAnchor).toHaveBeenCalledWith({
      pdfDocumentId: "spot-pdf-1",
      fileId: "spot-file-1",
      businessType: "spot_procurement_version",
      businessId: "spot-version-1",
      approvalInstanceId: null
    });
    expect(storage.read).toHaveBeenCalledWith("generated/spot-file-1.pdf");
    expect(generationClaimLookup).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        action: "approval.form.download",
        businessType: "spot_procurement_version",
        businessId: "spot-version-1"
      })
    );
  });

  it("does not expose internal user accounts in approval form names or watermark", async () => {
    const prisma = buildPrisma({
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue({ id: "pdf-1", fileId: "file-1" }),
        create: jest.fn()
      },
      user: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue(null)
      }
    });
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })),
      uploadPrivateFile: jest.fn(),
      assertCanDownloadApprovalFormByBusiness: jest.fn().mockResolvedValue(undefined),
      assertApprovalFormArchiveAnchor: jest.fn().mockResolvedValue(undefined)
    };
    const audit = { record: jest.fn() };
    const auth = { confirmPassword: jest.fn().mockResolvedValue({ ok: true }) };
    const service = new ApprovalFormService(
      prisma as never,
      files as never,
      audit as never,
      auth as never
    );
    const renderPdf = jest.fn().mockResolvedValue(await fixturePdf());
    (service as unknown as { renderPdf: typeof renderPdf }).renderPdf = renderPdf;

    await service.renderForDownload(
      "payment_request",
      "pay-1",
      "downloader-internal-id",
      "current-password",
      "付款审批复核"
    );

    expect(renderPdf).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(prisma, expect.objectContaining({ action: "approval.form.download" }));
  });

  it("allows passwordless authenticated downloads while still verifying password when explicitly provided", async () => {
    const confirmPassword = jest.fn().mockRejectedValue(new BadRequestException("当前登录密码不正确"));
    const assertCanDownloadApprovalFormByBusiness = jest.fn().mockRejectedValue(new ForbiddenException("无权下载"));
    const service = new ApprovalFormService(
      buildPrisma() as never,
      { assertCanDownloadApprovalFormByBusiness, assertApprovalFormArchiveAnchor: jest.fn() } as never,
      { record: jest.fn() } as never,
      { confirmPassword } as never
    );

    // 不传密码时不再报“密码必填”，直接进入业务权限校验
    await expect(
      service.renderForDownload("payment_request", "pay-1", "user-chair", "", "")
    ).rejects.toThrow("无权下载");
    expect(confirmPassword).not.toHaveBeenCalled();

    // 未授权下载者即使显式传入密码，也必须先被权限拦截，绝不触发 bcrypt 验密
    await expect(
      service.renderForDownload("payment_request", "pay-1", "user-chair", "wrong-pass", "付款审批复核")
    ).rejects.toThrow("无权下载");
    expect(confirmPassword).not.toHaveBeenCalled();

    // 显式传错密码且已获下载授权时依然校验拦截
    assertCanDownloadApprovalFormByBusiness.mockResolvedValueOnce(undefined);
    await expect(
      service.renderForDownload("payment_request", "pay-1", "user-chair", "wrong-pass", "付款审批复核")
    ).rejects.toThrow("当前登录密码不正确");
    expect(confirmPassword).toHaveBeenCalledWith("user-chair", "wrong-pass");
  });

  it("uses business message when downloading approval form before approval completion", async () => {
    const prisma = buildPrisma({
      approvalInstance: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(null)
      },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn()
      }
    });
    const service = new ApprovalFormService(
      prisma as never,
      {
        assertCanDownloadApprovalFormByBusiness: jest.fn().mockRejectedValue(
          new Error("当前业务尚未完成审批，暂不能下载审批单")
        ),
        assertApprovalFormArchiveAnchor: jest.fn()
      } as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn().mockResolvedValue({ ok: true }) } as never
    );

    await expect(
      service.renderForDownload(
        "payment_request",
        "pay-1",
        "user-chair",
        "current-password",
        "付款审批复核"
      )
    ).rejects.toThrow("当前业务尚未完成审批，暂不能下载审批单");
  });

  it("uses business message when completed approval disappears before approval form download", async () => {
    const prisma = buildPrisma({
      approvalInstance: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(null)
      },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue({ id: "pdf-1", fileId: "file-1" }),
        create: jest.fn()
      }
    });
    const service = new ApprovalFormService(
      prisma as never,
      {
        assertCanDownloadApprovalFormByBusiness: jest.fn().mockResolvedValue(undefined),
        assertApprovalFormArchiveAnchor: jest.fn().mockResolvedValue(undefined)
      } as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn().mockResolvedValue({ ok: true }) } as never
    );

    await expect(
      service.renderForDownload(
        "payment_request",
        "pay-1",
        "user-chair",
        "current-password",
        "付款审批复核"
      )
    ).rejects.toThrow("当前业务尚未完成审批，暂不能下载审批单");
  });

  it("skips generation when the approval is not completed", async () => {
    const prisma = buildPrisma({
      approvalInstance: {
        findUnique: jest.fn().mockResolvedValue({ id: "inst-1", status: "in_progress" })
      }
    });
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })), uploadPrivateFile: jest.fn() };
    const service = new ApprovalFormService(prisma as never, files as never, { record: jest.fn() } as never);

    const result = await service.generateForInstance("inst-1", "user-chair");

    expect(result).toBeNull();
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
  });

  it("为零星采购申请和付款组装共享审批单摘要", async () => {
    const prisma = {
      spotProcurementVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-spot-1",
          procurementId: "procurement-1",
          versionNo: 1,
          reason: "临时增加砌筑作业面",
          supplierNameSnapshot: "利民建材店",
          totalAmountCents: 1350n,
          status: "approval_pending"
        })
      },
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "procurement-1",
          projectId: "project-1",
          code: "LXCG-001",
          supplierNameSnapshot: "利民建材店"
        })
      },
      spotProcurementLine: {
        findMany: jest.fn().mockResolvedValue([
          {
            sortOrder: 1,
            materialName: "免烧砖",
            specification: "240×115×53",
            unit: "块",
            quantity: { toString: () => "3" },
            invoiceMode: "invoice",
            invoiceType: "vat_special",
            vatRateLabelSnapshot: "13%",
            unitPrice: { toString: () => "4.5" },
            amountCents: 1350n,
            note: "现场急用"
          },
          {
            sortOrder: 2,
            materialName: "水泥",
            specification: "P.O 42.5",
            unit: "袋",
            quantity: { toString: () => "2" },
            invoiceMode: "invoice",
            invoiceType: "vat_general",
            vatRateLabelSnapshot: "3%",
            unitPrice: { toString: () => "20" },
            amountCents: 4000n,
            note: null
          },
          {
            sortOrder: 3,
            materialName: "手套",
            specification: null,
            unit: "包",
            quantity: { toString: () => "1" },
            invoiceMode: "no_invoice",
            invoiceType: null,
            vatRateLabelSnapshot: null,
            unitPrice: { toString: () => "8" },
            amountCents: 800n,
            note: null
          }
        ])
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({ id: "project-1", name: "一号项目" })
      },
      spotProcurementPayment: {
        findUnique: jest.fn().mockResolvedValue({
          id: "spot-payment-1",
          procurementId: "procurement-1",
          procurementVersionId: "version-spot-1",
          projectId: "project-1",
          code: "LXCG-001-V1-P001",
          settlementAmountCents: 1350n,
          supplierBalanceAmountCents: 300n,
          companyPaymentAmountCents: 1050n,
          paidAmountCents: 500n,
          canceledAmountCents: 0n,
          status: "partially_paid"
        })
      },
      spotProcurementPaymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            amountCents: 500n,
            paidAt: new Date("2026-07-17T08:00:00.000Z"),
            paymentMethod: "bank_transfer",
            voucherFileId: "voucher-1"
          }
        ])
      },
      spotProcurementDiscrepancy: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      spotProcurementRefund: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      supplierBalanceEntry: {
        findUnique: jest.fn().mockResolvedValue(null)
      }
    };
    const service = new ApprovalFormService(prisma as never);
    const resolveSummary = (
      service as unknown as {
        resolveBusinessSummary(
          client: unknown,
          businessType: string,
          businessId: string,
          context: { applicantName: string; companyName: string }
        ): Promise<Array<{ label: string; value: string }>>;
      }
    ).resolveBusinessSummary.bind(service);

    const procurementRows = await resolveSummary(
      prisma,
      "spot_procurement_version",
      "version-spot-1",
      { applicantName: "物资员甲", companyName: "" }
    );
    const paymentRows = await resolveSummary(
      prisma,
      "spot_procurement_payment",
      "spot-payment-1",
      { applicantName: "经办人乙", companyName: "" }
    );

    expect(procurementRows).toEqual(
      expect.arrayContaining([
        { label: "项目名称", value: "一号项目" },
        { label: "采购原因", value: "临时增加砌筑作业面" },
        expect.objectContaining({
          label: "材料明细 1",
          value: expect.stringContaining("免烧砖")
        }),
        expect.objectContaining({
          label: "材料明细 2",
          value: expect.stringContaining("水泥")
        }),
        expect.objectContaining({
          label: "材料明细 3",
          value: expect.stringContaining("手套")
        })
      ])
    );
    expect(paymentRows).toEqual(
      expect.arrayContaining([
        { label: "结算申请金额", value: "13.50 元" },
        { label: "供应商余额抵扣", value: "3.00 元" },
        { label: "公司付款申请", value: "10.50 元" },
        { label: "累计实际付款", value: "5.00 元" },
        { label: "付款申请状态", value: "部分已付款" },
        { label: "公司实际付款事实", value: "部分已付" }
      ])
    );
  });

  it("付款主体变更后 A5 固定签字格只使用当前重审轮次", async () => {
    const oldSignature = Buffer.from("old frozen signature");
    const currentSignature = PNG_1X1;
    const allLogs = [
      {
        actionKey: "approve",
        approvedRoleKey: "comprehensive_director",
        name: "旧综合部主管",
        position: "综合部主管",
        action: "通过",
        signedAt: "2026-07-18 09:00:00",
        comment: "",
        relationship: "",
        signature: oldSignature
      },
      {
        actionKey: "approve",
        approvedRoleKey: "project_manager",
        name: "旧项目经理",
        position: "项目经理",
        action: "通过",
        signedAt: "2026-07-18 10:00:00",
        comment: "",
        relationship: "",
        signature: oldSignature
      },
      {
        actionKey: "payer_changed_reapproval",
        approvedRoleKey: null,
        name: "财务主管",
        position: "财务主管",
        action: "变更付款主体并重审",
        signedAt: "2026-07-18 11:00:00",
        comment: "换为实际出款公司",
        relationship: "",
        signature: null
      },
      {
        actionKey: "submit",
        approvedRoleKey: null,
        name: "杨帅",
        position: "历史签名未冻结",
        action: "提交",
        signedAt: "2026-07-18 11:30:00",
        comment: "",
        relationship: "",
        signature: currentSignature
      },
      {
        actionKey: "approve",
        approvedRoleKey: null,
        name: "历史项目经理",
        position: "项目经理",
        action: "通过",
        signedAt: "2026-07-18 11:45:00",
        comment: "历史记录未冻结审批岗位",
        relationship: "",
        signature: currentSignature
      },
      {
        actionKey: "approve",
        approvedRoleKey: "comprehensive_director",
        name: "新综合部主管",
        position: "综合部主管",
        action: "通过",
        signedAt: "2026-07-18 12:00:00",
        comment: "",
        relationship: "",
        signature: currentSignature
      }
    ];
    const prisma = {
      spotProcurementPayment: {
        findUnique: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "LXCG-001-V1-P001",
          procurementVersionId: "version-1",
          projectId: "project-1",
          submittedAt: new Date("2026-07-18T08:00:00.000Z"),
          createdAt: new Date("2026-07-18T07:00:00.000Z"),
          payerCompanyNameSnapshot: "云南建工测试公司",
          paymentNote: "零星材料付款",
          approvalAmountCents: 440000n,
          paymentType: "company_direct",
          paymentMethod: "bank_transfer"
        })
      },
      spotProcurementVersion: {
        findUnique: jest.fn().mockResolvedValue({ reason: "现场急用" })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({ name: "一号项目" })
      },
      spotProcurementPaymentChannel: {
        findMany: jest.fn().mockResolvedValue([])
      },
      spotProcurementPaymentMethodOption: {
        findMany: jest.fn().mockResolvedValue([{ paymentMethod: "bank_transfer" }])
      }
    };
    const service = new ApprovalFormService(prisma as never);
    const internal = service as unknown as {
      buildRenderInput: jest.Mock;
      buildSpotProcurementApprovalFormInput(
        instance: object
      ): Promise<{
        kind: string;
        signatures: Record<
          string,
          { name: string | null; signature: Buffer | null }
        >;
      }>;
    };
    internal.buildRenderInput = jest.fn().mockResolvedValue({
      title: "项目零星付款申请单",
      companyName: "",
      businessCode: "LXCG-001-V1-P001",
      applicantName: "杨帅",
      summary: [],
      nodes: [],
      logs: allLogs
    });

    const result = await internal.buildSpotProcurementApprovalFormInput({
status: "approved",
updatedAt: new Date("2026-06-24T08:30:00Z"),
      id: "approval-1",
      businessType: "spot_procurement_payment",
      businessId: "payment-1",
      applicantUserId: "material-1",
      frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"] }]
    });

    expect(result.signatures.comprehensiveDirector?.name).toBe("新综合部主管");
    expect(result.signatures.comprehensiveDirector?.signature).toBe(currentSignature);
    expect(result.signatures.projectManager?.name).toBeNull();
    expect(result.signatures.projectManager?.signature).toBeNull();
    expect(allLogs).toHaveLength(6);
    expect(internal.buildRenderInput).toHaveBeenCalledTimes(1);
  });

  it("付款审批单展示退款结算且退款不改写公司实际付款事实", async () => {
    const prisma = {
      spotProcurementPayment: {
        findUnique: jest.fn().mockResolvedValue({
          id: "payment-refund-1",
          procurementId: "procurement-1",
          procurementVersionId: "version-1",
          projectId: "project-1",
          code: "LXCG-001-P001",
          status: "partially_paid",
          settlementAmountCents: 1000n,
          supplierBalanceAmountCents: 0n,
          companyPaymentAmountCents: 1000n,
          executedSupplierBalanceAmountCents: 0n,
          canceledAmountCents: 0n,
          canceledCompanyPaymentAmountCents: 0n,
          canceledSupplierBalanceAmountCents: 0n,
          payeeNameSnapshot: "利民建材店"
        })
      },
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "procurement-1",
          code: "LXCG-001",
          supplierNameSnapshot: "利民建材店"
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          name: "一号项目"
        })
      },
      spotProcurementPaymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "execution-1",
            amountCents: 900n,
            paidAt: new Date("2026-07-17T08:00:00.000Z"),
            paymentMethod: "bank_transfer",
            voucherFileId: "payment-voucher-1"
          }
        ])
      },
      spotProcurementDiscrepancy: {
        findFirst: jest.fn().mockResolvedValue({
          id: "discrepancy-1",
          procurementId: "procurement-1",
          procurementVersionId: "version-1",
          status: "resolved",
          actualCostCentsSnapshot: 800n,
          shortageAmountCents: 200n,
          canceledUnexecutedAmountCents: 0n,
          overpaidAmountCents: 100n,
          resolutionType: "full_refund",
          supplierBalanceEntryId: null,
          updatedAt: new Date("2026-07-17T09:00:00.000Z")
        })
      },
      spotProcurementRefund: {
        findUnique: jest.fn().mockResolvedValue({
          id: "refund-1",
          discrepancyId: "discrepancy-1",
          procurementId: "procurement-1",
          amountCents: 100n,
          receivedAt: new Date("2026-07-17T10:00:00.000Z"),
          refundMethod: "bank_transfer",
          voucherFileId: "refund-voucher-1"
        })
      },
      supplierBalanceEntry: {
        findUnique: jest.fn().mockResolvedValue(null)
      }
    };
    const service = new ApprovalFormService(
      prisma as never
    ) as unknown as {
      resolveBusinessSummary(
        client: unknown,
        businessType: string,
        businessId: string,
        context: {
          applicantName: string;
          companyName: string;
        }
      ): Promise<Array<{ label: string; value: string }>>;
    };

    const rows = await service.resolveBusinessSummary(
      prisma,
      "spot_procurement_payment",
      "payment-refund-1",
      { applicantName: "经办人", companyName: "" }
    );

    expect(rows).toEqual(
      expect.arrayContaining([
        { label: "累计实际付款", value: "9.00 元" },
        { label: "公司实际付款事实", value: "部分已付" },
        { label: "本次采购实际成本", value: "8.00 元" },
        { label: "少货差额", value: "2.00 元" },
        {
          label: "差异处置",
          value: "已解决；整笔退款"
        },
        {
          label: "已确认到账退款",
          value: expect.stringContaining("1.00 元")
        }
      ])
    );
  });

  it("付款审批单展示整笔转入供应商余额事实", async () => {
    const prisma = {
      spotProcurementPayment: {
        findUnique: jest.fn().mockResolvedValue({
          id: "payment-balance-1",
          procurementId: "procurement-1",
          procurementVersionId: "version-1",
          projectId: "project-1",
          code: "LXCG-001-P001",
          status: "paid",
          settlementAmountCents: 1000n,
          supplierBalanceAmountCents: 0n,
          companyPaymentAmountCents: 1000n,
          executedSupplierBalanceAmountCents: 0n,
          canceledAmountCents: 0n,
          canceledCompanyPaymentAmountCents: 0n,
          canceledSupplierBalanceAmountCents: 0n,
          payeeNameSnapshot: "利民建材店"
        })
      },
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          code: "LXCG-001",
          supplierNameSnapshot: "利民建材店"
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          name: "一号项目"
        })
      },
      spotProcurementPaymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "execution-1",
            amountCents: 1000n,
            paidAt: new Date("2026-07-17T08:00:00.000Z"),
            paymentMethod: "bank_transfer",
            voucherFileId: "payment-voucher-1"
          }
        ])
      },
      spotProcurementDiscrepancy: {
        findFirst: jest.fn().mockResolvedValue({
          id: "discrepancy-1",
          procurementId: "procurement-1",
          procurementVersionId: "version-1",
          status: "resolved",
          actualCostCentsSnapshot: 800n,
          shortageAmountCents: 200n,
          canceledUnexecutedAmountCents: 0n,
          overpaidAmountCents: 200n,
          resolutionType: "full_supplier_balance",
          supplierBalanceEntryId: "balance-entry-1",
          updatedAt: new Date("2026-07-17T09:00:00.000Z")
        })
      },
      spotProcurementRefund: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      supplierBalanceEntry: {
        findUnique: jest.fn().mockResolvedValue({
          id: "balance-entry-1",
          procurementId: "procurement-1",
          entryType: "credit_from_discrepancy",
          availableDeltaCents: 200n,
          reservedDeltaCents: 0n
        })
      }
    };
    const service = new ApprovalFormService(
      prisma as never
    ) as unknown as {
      resolveBusinessSummary(
        client: unknown,
        businessType: string,
        businessId: string,
        context: {
          applicantName: string;
          companyName: string;
        }
      ): Promise<Array<{ label: string; value: string }>>;
    };

    const rows = await service.resolveBusinessSummary(
      prisma,
      "spot_procurement_payment",
      "payment-balance-1",
      { applicantName: "经办人", companyName: "" }
    );

    expect(rows).toEqual(
      expect.arrayContaining([
        {
          label: "差异处置",
          value: "已解决；整笔转供应商余额"
        },
        {
          label: "已转入供应商余额",
          value: "2.00 元"
        }
      ])
    );
  });

  it("零星采购未通过审批时不生成或刷新原始审批单", async () => {
    const prisma: Record<string, unknown> = {
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-1",
          businessType: "spot_procurement_version",
          businessId: "version-spot-1",
          status: "approval_pending",
          applicantUserId: "material-1",
          frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"] }],
          updatedAt: new Date("2026-07-17T08:00:00.000Z")
        })
      },
      approvalActionLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      spotProcurementVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-spot-1",
          procurementId: "procurement-1",
          updatedAt: new Date("2026-07-17T08:00:00.000Z")
        })
      },
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue({ projectId: "project-1", code: "LXCG-001" })
      },
      project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1", name: "一号项目" }) },
      spotProcurementLine: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) }
    };
    prisma.pdfDocument = { findFirst: jest.fn().mockResolvedValue(null) };
    prisma.auditLog = { findFirst: jest.fn().mockResolvedValue(null) };
    prisma.$transaction = jest.fn(async (callback: (tx: unknown) => unknown) => callback(prisma));
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })),
      uploadPrivateFile: jest.fn().mockRejectedValue(new Error("cos://private/secret-token"))
    };
    const service = new ApprovalFormService(prisma as never, files as never, audit as never);
    const tryRefresh = (
      service as unknown as {
        tryRefreshLatestForBusiness(
          businessType: string,
          businessId: string,
          actorUserId: string,
          trigger: string
        ): Promise<void>;
      }
    ).tryRefreshLatestForBusiness.bind(service);

    await expect(
      tryRefresh(
        "spot_procurement_version",
        "version-spot-1",
        "material-1",
        "approval.submit"
      )
    ).resolves.toBeUndefined();
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("付款审批单只按未作废执行明细判断已付事实", async () => {
    const executions = { findMany: jest.fn().mockResolvedValue([]) };
    const prisma = {
      spotProcurementPayment: {
        findUnique: jest.fn().mockResolvedValue({
          id: "payment-1",
          procurementId: "procurement-1",
          procurementVersionId: "version-1",
          projectId: "project-1",
          code: "LXCG-001-P001",
          settlementAmountCents: 1000n,
          supplierBalanceAmountCents: 0n,
          companyPaymentAmountCents: 1000n,
          paidAmountCents: 999n,
          executedSupplierBalanceAmountCents: 0n,
          canceledAmountCents: 0n,
          canceledCompanyPaymentAmountCents: 0n,
          payeeNameSnapshot: "利民建材店"
        })
      },
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "procurement-1",
          code: "LXCG-001",
          supplierNameSnapshot: "利民建材店"
        })
      },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "一号项目" }) },
      spotProcurementPaymentExecution: executions,
      spotProcurementDiscrepancy: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      spotProcurementRefund: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      supplierBalanceEntry: {
        findUnique: jest.fn().mockResolvedValue(null)
      }
    };
    const service = new ApprovalFormService(prisma as never) as unknown as {
      resolveBusinessSummary(
        client: unknown,
        businessType: string,
        businessId: string,
        context: { applicantName: string; companyName: string }
      ): Promise<Array<{ label: string; value: string }>>;
    };

    const rows = await service.resolveBusinessSummary(
      prisma,
      "spot_procurement_payment",
      "payment-1",
      { applicantName: "经办人", companyName: "" }
    );

    expect(executions.findMany).toHaveBeenCalledWith({
      where: { paymentId: "payment-1", voidedAt: null },
      orderBy: [{ paidAt: "asc" }, { id: "asc" }]
    });
    expect(rows).toEqual(
      expect.arrayContaining([
        { label: "累计实际付款", value: "0.00 元" },
        { label: "付款申请状态", value: "状态未读取" },
        { label: "公司实际付款事实", value: "未付款" }
      ])
    );
  });

  it.each([
    ["draft", "草稿", 0n, "未付款"],
    ["approval_pending", "审批中", 0n, "未付款"],
    ["approved_pending_payment", "已审批待付款", 0n, "未付款"],
    ["returned", "已退回", 0n, "未付款"],
    ["rejected", "已驳回", 0n, "未付款"],
    ["withdrawn", "已撤回", 0n, "未付款"],
    ["voided", "已作废", 0n, "未付款"],
    ["partially_paid", "部分已付款", 400n, "部分已付"],
    ["paid", "已付款", 1000n, "已付款"],
    ["settled", "已结清", 1000n, "已付款"],
    ["invalidated", "已失效", 0n, "未付款"]
  ])(
    "付款审批单分开表达业务状态 %s 与有效实付事实",
    async (status, expectedStatus, executionAmountCents, expectedExecutionFact) => {
      const prisma = {
        spotProcurementPayment: {
          findUnique: jest.fn().mockResolvedValue({
            id: "payment-status-1",
            procurementId: "procurement-1",
            procurementVersionId: "version-1",
            projectId: "project-1",
            code: "LXCG-STATUS-P001",
            status,
            settlementAmountCents: 1000n,
            supplierBalanceAmountCents: 0n,
            companyPaymentAmountCents: 1000n,
            executedSupplierBalanceAmountCents: 0n,
            canceledAmountCents: 0n,
            canceledCompanyPaymentAmountCents: 0n,
            payeeNameSnapshot: "利民建材店"
          })
        },
        spotProcurement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "procurement-1",
            code: "LXCG-STATUS",
            supplierNameSnapshot: "利民建材店"
          })
        },
        project: { findUnique: jest.fn().mockResolvedValue({ name: "一号项目" }) },
        spotProcurementPaymentExecution: {
          findMany: jest.fn().mockResolvedValue(
            executionAmountCents > 0n
              ? [
                  {
                    id: "execution-1",
                    amountCents: executionAmountCents,
                    paidAt: new Date("2026-07-17T08:00:00.000Z"),
                    paymentMethod: "bank_transfer",
                    voucherFileId: "voucher-1"
                  }
                ]
              : []
          )
        },
        spotProcurementDiscrepancy: {
          findFirst: jest.fn().mockResolvedValue(null)
        },
        spotProcurementRefund: {
          findUnique: jest.fn().mockResolvedValue(null)
        },
        supplierBalanceEntry: {
          findUnique: jest.fn().mockResolvedValue(null)
        }
      };
      const service = new ApprovalFormService(prisma as never) as unknown as {
        resolveBusinessSummary(
          client: unknown,
          businessType: string,
          businessId: string,
          context: { applicantName: string; companyName: string }
        ): Promise<Array<{ label: string; value: string }>>;
      };

      const rows = await service.resolveBusinessSummary(
        prisma,
        "spot_procurement_payment",
        "payment-status-1",
        { applicantName: "经办人", companyName: "" }
      );

      expect(rows).toEqual(
        expect.arrayContaining([
          { label: "付款申请状态", value: expectedStatus },
          { label: "公司实际付款事实", value: expectedExecutionFact }
        ])
      );
    }
  );

  it("零星采购审批未完成时即使已有内部 PDF 也不开放正式下载", async () => {
    const prisma = {
 approvalActionLog: { findFirst: jest.fn().mockResolvedValue({id: "log-1"}) },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({ id: "approval-1", status: "approval_pending" })
      },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue({ id: "pdf-1", fileId: "file-1" })
      }
    };
    const service = new ApprovalFormService(prisma as never);

    await expect(
      service.getOrCreateByBusiness(
        "spot_procurement_version",
        "version-1",
        "material-1"
      )
    ).rejects.toThrow("当前业务尚未完成审批，暂不能生成审批单");
    expect(prisma.pdfDocument.findFirst).not.toHaveBeenCalled();
  });

  it.each([
    ["退回草稿", "draft", "approved"],
    ["新一轮审批中", "in_approval", "in_progress"]
  ])("合同%s时不把旧审批单与当前业务内容重新渲染", async (
    _label,
    versionStatus,
    latestApprovalStatus
  ) => {
    const prisma = {
 approvalActionLog: { findFirst: jest.fn().mockResolvedValue({id: "log-1"}) },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "latest-approval",
          status: latestApprovalStatus
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ status: versionStatus })
      },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue({
          id: "old-pdf",
          approvalInstanceId: "old-approved"
        })
      }
    };
    const service = new ApprovalFormService(prisma as never);

    await expect(service.getOrCreateByBusiness(
      "contract_version",
      "version-1",
      "contract-staff-1"
    )).rejects.toThrow("当前业务尚未完成审批，暂不能生成审批单");
    expect(prisma.pdfDocument.findFirst).not.toHaveBeenCalled();
  });

  it("合同新一轮审批通过后只选择最新批准实例的审批单", async () => {
    const currentPdf = {
      id: "current-pdf",
      approvalInstanceId: "new-approved"
    };
    const prisma = {
 approvalActionLog: { findFirst: jest.fn().mockResolvedValue({id: "log-1"}) },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "new-approved",
          status: "approved"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ status: "approved_pending_seal" })
      },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue(currentPdf)
      }
    };
    const service = new ApprovalFormService(prisma as never);

    await expect(service.getOrCreateByBusiness(
      "contract_version",
      "version-1",
      "contract-staff-1"
    )).resolves.toBe(currentPdf);
    expect(prisma.approvalInstance.findFirst).toHaveBeenCalledWith({
      where: { businessType: "contract_version", businessId: "version-1" },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }]
    });
    expect(prisma.pdfDocument.findFirst).toHaveBeenCalledWith({
      where: { approvalInstanceId: "new-approved" }
    });
  });

  it("审批通过后只创建一次零星采购原始审批单，后续付款触发不会替换它", async () => {
    const updatedAt = new Date("2026-07-18T08:00:00.000Z");
    const instance = {

      id: "approval-1",
      businessType: "spot_procurement_version",
      businessId: "version-1",
      status: "approved",
      applicantUserId: "material-1",
      frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"] }],
      updatedAt
    };
    const sourceTx = {
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(instance) },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue({ id: "log-1" }) },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const associationTx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "version-1" }]),
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(instance) },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue({ id: "log-1" }) },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: "pdf-1", fileId: "file-1" }),
        update: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest
        .fn()
        .mockImplementationOnce(async (callback: (tx: unknown) => unknown) => callback(sourceTx))
        .mockImplementationOnce(async (callback: (tx: unknown) => unknown) => callback(associationTx))
    };
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })),
      uploadPrivateFile: jest.fn().mockResolvedValue({ id: "file-1" }),
      linkFileReplacement: jest.fn()
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new ApprovalFormService(prisma as never, files as never, audit as never);
    const internal = service as unknown as {
      buildSpotProcurementApprovalFormInput: jest.Mock;
    };
    internal.buildSpotProcurementApprovalFormInput = jest.fn().mockResolvedValue({
      kind: "application",
      approvals: [{ position: "物资部主管", name: "签批人", signedAt: "2026-07-18 09:00", comment: "同意", relationship: "", signature: PNG_1X1 }],
      projectName: "一号项目",
      procurementCode: "LXCG-001",
      applicationDepartment: "工程部",
      applicationName: "杨帅",
      purchaserDepartment: "物资部",
      purchaserName: "杨帅",
      requestedArrivalAt: updatedAt,
      reason: "现场急需材料",
      lines: [],
      signatures: {
        materialDirector: { name: "张齐", signedAt: updatedAt },
        projectManager: { name: "马利江", signedAt: updatedAt }
      }
    });

    await expect(
      service.refreshLatestForBusiness(
        "spot_procurement_version",
        "version-1",
        "material-1",
        "approval.approve"
      )
    ).resolves.toEqual({ id: "pdf-1", fileId: "file-1" });

    expect(associationTx.pdfDocument.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        templateKey: "spot_procurement_approval_original_v1",
        fileId: "file-1"
      })
    });
    expect(associationTx.pdfDocument.update).not.toHaveBeenCalled();
    expect(files.linkFileReplacement).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      associationTx,
      expect.objectContaining({ action: "approval.form.freeze" })
    );
  });

  it("真实付款、退款或发票后的派生触发只复用已冻结原件", async () => {
    const instance = {
      id: "approval-payment-1",
      businessType: "spot_procurement_payment",
      businessId: "payment-1",
      status: "approved",
      applicantUserId: "handler-1",
      frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"] }],
      updatedAt: new Date("2026-07-18T08:00:00.000Z")
    };
    const currentPdf = { id: "pdf-original", fileId: "file-original" };
    const tx = {
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(instance) },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(currentPdf) }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: unknown) => unknown) => callback(tx))
    };
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })), uploadPrivateFile: jest.fn(), linkFileReplacement: jest.fn() };
    const service = new ApprovalFormService(
      prisma as never,
      files as never,
      { record: jest.fn() } as never
    );

    await expect(
      service.refreshLatestForBusiness(
        "spot_procurement_payment",
        "payment-1",
        "finance-1",
        "payment.execution.record"
      )
    ).resolves.toEqual(currentPdf);

    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
    expect(files.linkFileReplacement).not.toHaveBeenCalled();
  });

  it.skip("旧版：在业务行锁后切换最新 PDF 指针并保留文件替换链", async () => {
    const updatedAt = new Date("2026-07-17T08:00:00.000Z");
    const instance = {

      id: "approval-1",
      businessType: "spot_procurement_version",
      businessId: "version-1",
      status: "approved",
      applicantUserId: "material-1",
      frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"] }],
      updatedAt
    };
    const sourceTx = {
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(instance) },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue({ id: "log-1" }) },
      spotProcurementVersion: { findUnique: jest.fn().mockResolvedValue({ updatedAt }) },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue({ id: "pdf-1", fileId: "old-file" }) },
      auditLog: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const associationTx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "version-1" }]),
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(instance) },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue({ id: "log-1" }) },
      spotProcurementVersion: { findUnique: jest.fn().mockResolvedValue({ updatedAt }) },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue({ id: "pdf-1", fileId: "old-file" }),
        update: jest.fn().mockResolvedValue({ id: "pdf-1", fileId: "new-file" }),
        create: jest.fn()
      },
      auditLog: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = {
      $transaction: jest
        .fn()
        .mockImplementationOnce(async (callback: (tx: unknown) => unknown) => callback(sourceTx))
        .mockImplementationOnce(async (callback: (tx: unknown) => unknown) => callback(associationTx))
    };
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })),
      uploadPrivateFile: jest.fn().mockResolvedValue({ id: "new-file" }),
      linkFileReplacement: jest.fn().mockResolvedValue(undefined)
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new ApprovalFormService(prisma as never, files as never, audit as never);
    const internal = service as unknown as {
      buildRenderInput: jest.Mock;
      renderPdf: jest.Mock;
    };
    internal.buildRenderInput = jest.fn().mockResolvedValue({
      title: "项目零星材料采购申请单",
      companyName: "",
      businessCode: "LXCG-001",
      applicantName: "物资员",
      summary: [],
      nodes: [],
      logs: []
    });
    internal.renderPdf = jest.fn().mockResolvedValue(await fixturePdf());

    await service.refreshLatestForBusiness(
      "spot_procurement_version",
      "version-1",
      "material-1",
      "approval.approve"
    );

    expect(associationTx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      associationTx.pdfDocument.findFirst.mock.invocationCallOrder[0]
    );
    expect(files.linkFileReplacement).toHaveBeenCalledWith(associationTx, {
      newFileId: "new-file",
      oldFileId: "old-file",
      actorUserId: "material-1"
    });
    expect(associationTx.pdfDocument.update).toHaveBeenCalledWith({
      where: { id: "pdf-1" },
      data: { fileId: "new-file" }
    });
    expect(associationTx.pdfDocument.create).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      associationTx,
      expect.objectContaining({
        action: "approval.form.refresh",
        metadata: expect.objectContaining({
          pdfDocumentId: "pdf-1",
          newFileId: "new-file",
          oldFileId: "old-file",
          trigger: "approval.approve",
          sourceSnapshotToken: expect.objectContaining({
            approvalInstanceId: "approval-1",
            latestActionLogId: "log-1",
            businessUpdatedAt: updatedAt.toISOString()
          })
        })
      })
    );
  });

  it.skip("旧版：实付并发变化时旧快照 PDF 不能覆盖新付款事实", async () => {
    const updatedAt = new Date("2026-07-17T08:00:00.000Z");
    const instance = {

      id: "approval-payment-1",
      businessType: "spot_procurement_payment",
      businessId: "payment-1",
      status: "approved",
      applicantUserId: "material-1",
      frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"] }],
      updatedAt
    };
    const sourceTx = {
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(instance) },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue({ id: "log-1" }) },
      spotProcurementPayment: {
        findUnique: jest.fn().mockResolvedValue({
          procurementId: "procurement-1",
          procurementVersionId: "version-1",
          updatedAt
        })
      },
      spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementDiscrepancy: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      auditLog: { findFirst: jest.fn() }
    };
    const associationTx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "payment-1" }]),
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(instance) },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue({ id: "log-1" }) },
      spotProcurementPayment: {
        findUnique: jest.fn().mockResolvedValue({
          procurementId: "procurement-1",
          procurementVersionId: "version-1",
          updatedAt
        })
      },
      spotProcurementPaymentExecution: {
        findMany: jest.fn().mockResolvedValue([{ id: "execution-new", amountCents: 500n }])
      },
      spotProcurementDiscrepancy: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      pdfDocument: { findFirst: jest.fn(), update: jest.fn(), create: jest.fn() },
      auditLog: { findFirst: jest.fn() }
    };
    const cleanupTx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "payment-1" }]),
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      fileObject: {
        findFirst: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    };
    const prisma = {
      $transaction: jest
        .fn()
        .mockImplementationOnce(async (callback: (tx: unknown) => unknown) => callback(sourceTx))
        .mockImplementationOnce(async (callback: (tx: unknown) => unknown) => callback(associationTx))
        .mockImplementationOnce(async (callback: (tx: unknown) => unknown) => callback(cleanupTx))
    };
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })),
      uploadPrivateFile: jest.fn().mockResolvedValue({ id: "stale-file" }),
      linkFileReplacement: jest.fn()
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new ApprovalFormService(prisma as never, files as never, audit as never);
    const internal = service as unknown as {
      buildRenderInput: jest.Mock;
      renderPdf: jest.Mock;
    };
    internal.buildRenderInput = jest.fn().mockResolvedValue({
      title: "项目零星材料付款审批单",
      companyName: "",
      businessCode: "LXCG-001-P001",
      applicantName: "经办人",
      summary: [],
      nodes: [],
      logs: []
    });
    internal.renderPdf = jest.fn().mockResolvedValue(await fixturePdf());

    await expect(
      service.refreshLatestForBusiness(
        "spot_procurement_payment",
        "payment-1",
        "finance-1",
        "payment.execution.record"
      )
    ).rejects.toThrow("审批或付款事实已变化");
    expect(files.linkFileReplacement).not.toHaveBeenCalled();
    expect(associationTx.pdfDocument.update).not.toHaveBeenCalled();
    expect(associationTx.pdfDocument.create).not.toHaveBeenCalled();
    expect(cleanupTx.pdfDocument.findFirst).toHaveBeenCalledWith({
      where: { fileId: "stale-file" },
      select: { id: true, businessType: true, businessId: true }
    });
    expect(cleanupTx.fileObject.updateMany).toHaveBeenCalledWith({
      where: {
        id: "stale-file",
        uploadedByUserId: "finance-1",
        storageStatus: "active",
        supersedesFileObjectId: null
      },
      data: { storageStatus: "quarantined" }
    });
    expect(audit.record).toHaveBeenCalledWith(
      cleanupTx,
      expect.objectContaining({
        action: "approval.form.orphan_file",
        metadata: expect.objectContaining({
          orphanFileId: "stale-file",
          reason: "stale_snapshot",
          cleanupStatus: "quarantined"
        })
      })
    );
  });

  it.skip("旧版：差异与退款事实变化会改变付款审批单快照", async () => {
    const updatedAt = new Date(
      "2026-07-17T08:00:00.000Z"
    );
    const instance = {
      id: "approval-payment-1",
      updatedAt
    };
    const discrepancyBase = {
      id: "discrepancy-1",
      procurementId: "procurement-1",
      procurementVersionId: "version-1",
      actualCostCentsSnapshot: 800n,
      shortageAmountCents: 200n,
      canceledUnexecutedAmountCents: 0n,
      overpaidAmountCents: 100n,
      resolutionType: "full_refund",
      supplierBalanceEntryId: null
    };
    const buildClient = (
      discrepancy: object,
      refund: object | null
    ) => ({
      approvalActionLog: {
        findFirst: jest.fn().mockResolvedValue({
          id: "log-1"
        })
      },
      spotProcurementPayment: {
        findUnique: jest.fn().mockResolvedValue({
          procurementId: "procurement-1",
          procurementVersionId: "version-1",
          updatedAt
        })
      },
      spotProcurementPaymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "execution-1", amountCents: 900n }
        ])
      },
      spotProcurementDiscrepancy: {
        findFirst: jest
          .fn()
          .mockResolvedValue(discrepancy)
      },
      spotProcurementRefund: {
        findUnique: jest.fn().mockResolvedValue(refund)
      },
      supplierBalanceEntry: {
        findUnique: jest.fn().mockResolvedValue(null)
      }
    });
    const beforeClient = buildClient(
      {
        ...discrepancyBase,
        status: "awaiting_refund",
        updatedAt: new Date(
          "2026-07-17T08:30:00.000Z"
        )
      },
      null
    );
    const afterClient = buildClient(
      {
        ...discrepancyBase,
        status: "resolved",
        updatedAt: new Date(
          "2026-07-17T09:30:00.000Z"
        )
      },
      {
        id: "refund-1",
        discrepancyId: "discrepancy-1",
        procurementId: "procurement-1",
        amountCents: 100n,
        receivedAt: new Date(
          "2026-07-17T09:00:00.000Z"
        ),
        refundMethod: "bank_transfer",
        voucherFileId: "refund-voucher-1"
      }
    );
    const service = new ApprovalFormService(
      {} as never
    ) as unknown as {
      loadSnapshotToken(
        client: unknown,
        approvalInstance: {
          id: string;
          updatedAt: Date;
        },
        businessType: string,
        businessId: string
      ): Promise<{
        activeExecutionFingerprint: string | null;
      }>;
    };

    const before = await service.loadSnapshotToken(
      beforeClient,
      instance,
      "spot_procurement_payment",
      "payment-1"
    );
    const after = await service.loadSnapshotToken(
      afterClient,
      instance,
      "spot_procurement_payment",
      "payment-1"
    );

    expect(before.activeExecutionFingerprint).not.toBe(
      after.activeExecutionFingerprint
    );
    expect(after.activeExecutionFingerprint).toContain(
      "refund-1"
    );
  });

  it.skip("旧版：上传后发现同一事实已有当前 PDF 时隔离未关联派生文件", async () => {
    const updatedAt = new Date("2026-07-17T08:00:00.000Z");
    const snapshotToken = {
      approvalInstanceId: "approval-1",
      approvalInstanceUpdatedAt: updatedAt.toISOString(),
      latestActionLogId: "log-1",
      businessUpdatedAt: updatedAt.toISOString(),
      activeExecutionFingerprint: null
    };
    const instance = {

      id: "approval-1",
      businessType: "spot_procurement_version",
      businessId: "version-1",
      status: "approved",
      applicantUserId: "material-1",
      frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"] }],
      updatedAt
    };
    const sourceTx = {
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(instance) },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue({ id: "log-1" }) },
      spotProcurementVersion: { findUnique: jest.fn().mockResolvedValue({ updatedAt }) },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      auditLog: { findFirst: jest.fn() }
    };
    const associationTx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "version-1" }]),
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(instance) },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue({ id: "log-1" }) },
      spotProcurementVersion: { findUnique: jest.fn().mockResolvedValue({ updatedAt }) },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue({ id: "pdf-current", fileId: "file-current" })
      },
      auditLog: {
        findFirst: jest.fn().mockResolvedValue({
          metadata: {
            pdfDocumentId: "pdf-current",
            newFileId: "file-current",
            sourceSnapshotToken: snapshotToken
          }
        })
      }
    };
    const cleanupTx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "version-1" }]),
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      fileObject: {
        findFirst: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    };
    const prisma = {
      $transaction: jest
        .fn()
        .mockImplementationOnce(async (callback: (tx: unknown) => unknown) => callback(sourceTx))
        .mockImplementationOnce(async (callback: (tx: unknown) => unknown) => callback(associationTx))
        .mockImplementationOnce(async (callback: (tx: unknown) => unknown) => callback(cleanupTx))
    };
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })),
      uploadPrivateFile: jest.fn().mockResolvedValue({ id: "file-orphan" }),
      linkFileReplacement: jest.fn()
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new ApprovalFormService(prisma as never, files as never, audit as never);
    const internal = service as unknown as { buildRenderInput: jest.Mock; renderPdf: jest.Mock };
    internal.buildRenderInput = jest.fn().mockResolvedValue({
      title: "项目零星材料采购申请单",
      companyName: "",
      businessCode: "LXCG-001",
      applicantName: "物资员",
      summary: [],
      nodes: [],
      logs: []
    });
    internal.renderPdf = jest.fn().mockResolvedValue(await fixturePdf());

    await expect(
      service.refreshLatestForBusiness(
        "spot_procurement_version",
        "version-1",
        "material-1",
        "approval.approve"
      )
    ).resolves.toEqual({ id: "pdf-current", fileId: "file-current" });
    expect(cleanupTx.fileObject.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { storageStatus: "quarantined" } })
    );
    expect(audit.record).toHaveBeenCalledWith(
      cleanupTx,
      expect.objectContaining({
        action: "approval.form.orphan_file",
        metadata: expect.objectContaining({
          orphanFileId: "file-orphan",
          reason: "already_current",
          cleanupStatus: "quarantined"
        })
      })
    );
  });

  it.skip("旧版：关联事务失败时隔离确认未绑定的派生 PDF 并保留原异常", async () => {
    const updatedAt = new Date("2026-07-17T08:00:00.000Z");
    const instance = {
status: "approved",

      id: "approval-1",
      businessType: "spot_procurement_version",
      businessId: "version-1",
      applicantUserId: "material-1",
      frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"] }],
      updatedAt
    };
    const sourceTx = {
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(instance) },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue({ id: "log-1" }) },
      spotProcurementVersion: { findUnique: jest.fn().mockResolvedValue({ updatedAt }) },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      auditLog: { findFirst: jest.fn() }
    };
    const associationError = new Error("association failed with private details");
    const associationTx = {
      $queryRaw: jest.fn().mockRejectedValue(associationError)
    };
    const cleanupTx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "version-1" }]),
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      fileObject: {
        findFirst: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    };
    const prisma = {
      $transaction: jest
        .fn()
        .mockImplementationOnce(async (callback: (tx: unknown) => unknown) => callback(sourceTx))
        .mockImplementationOnce(async (callback: (tx: unknown) => unknown) => callback(associationTx))
        .mockImplementationOnce(async (callback: (tx: unknown) => unknown) => callback(cleanupTx))
    };
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })),
      uploadPrivateFile: jest.fn().mockResolvedValue({ id: "file-orphan" }),
      linkFileReplacement: jest.fn()
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new ApprovalFormService(prisma as never, files as never, audit as never);
    const internal = service as unknown as { buildRenderInput: jest.Mock; renderPdf: jest.Mock };
    internal.buildRenderInput = jest.fn().mockResolvedValue({
      title: "项目零星材料采购申请单",
      companyName: "",
      businessCode: "LXCG-001",
      applicantName: "物资员",
      summary: [],
      nodes: [],
      logs: []
    });
    internal.renderPdf = jest.fn().mockResolvedValue(await fixturePdf());

    await expect(
      service.refreshLatestForBusiness(
        "spot_procurement_version",
        "version-1",
        "material-1",
        "approval.approve"
      )
    ).rejects.toBe(associationError);
    expect(cleanupTx.fileObject.updateMany).toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      cleanupTx,
      expect.objectContaining({
        metadata: expect.objectContaining({
          orphanFileId: "file-orphan",
          reason: "association_failed",
          cleanupStatus: "quarantined"
        })
      })
    );
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain("private details");
  });

  it.skip("旧版：关联提交结果不明时若 PDF 已绑定则绝不隔离当前文件", async () => {
    const updatedAt = new Date("2026-07-17T08:00:00.000Z");
    const instance = {
status: "approved",

      id: "approval-1",
      businessType: "spot_procurement_version",
      businessId: "version-1",
      applicantUserId: "material-1",
      frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"] }],
      updatedAt
    };
    const sourceTx = {
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(instance) },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue({ id: "log-1" }) },
      spotProcurementVersion: { findUnique: jest.fn().mockResolvedValue({ updatedAt }) },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      auditLog: { findFirst: jest.fn() }
    };
    const associationError = new Error("commit outcome unknown");
    const cleanupTx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "version-1" }]),
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue({
          id: "pdf-current",
          businessType: "spot_procurement_version",
          businessId: "version-1"
        })
      },
      fileObject: { updateMany: jest.fn() }
    };
    const prisma = {
      $transaction: jest
        .fn()
        .mockImplementationOnce(async (callback: (tx: unknown) => unknown) => callback(sourceTx))
        .mockRejectedValueOnce(associationError)
        .mockImplementationOnce(async (callback: (tx: unknown) => unknown) => callback(cleanupTx))
    };
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })),
      uploadPrivateFile: jest.fn().mockResolvedValue({ id: "file-maybe-current" }),
      linkFileReplacement: jest.fn()
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new ApprovalFormService(prisma as never, files as never, audit as never);
    const internal = service as unknown as { buildRenderInput: jest.Mock; renderPdf: jest.Mock };
    internal.buildRenderInput = jest.fn().mockResolvedValue({
      title: "项目零星材料采购申请单",
      companyName: "",
      businessCode: "LXCG-001",
      applicantName: "物资员",
      summary: [],
      nodes: [],
      logs: []
    });
    internal.renderPdf = jest.fn().mockResolvedValue(await fixturePdf());

    await expect(
      service.refreshLatestForBusiness(
        "spot_procurement_version",
        "version-1",
        "material-1",
        "approval.approve"
      )
    ).rejects.toBe(associationError);
    expect(cleanupTx.fileObject.updateMany).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      cleanupTx,
      expect.objectContaining({
        metadata: expect.objectContaining({
          orphanFileId: "file-maybe-current",
          cleanupStatus: "bound_pdf_preserved",
          boundPdfDocumentId: "pdf-current"
        })
      })
    );
  });

  it.skip("旧版：关联结果不明且已被下一版替换时保留合法历史 PDF", async () => {
    const cleanupTx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "version-1" }]),
      // 当前指针已指向下一版，所以本文件不再直接绑定 PdfDocument。
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      fileObject: {
        // 下一版 FileObject 已把它作为被替换前驱，证明它是合法历史件。
        findFirst: jest.fn().mockResolvedValue({ id: "file-next" }),
        updateMany: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (tx: unknown) => unknown) => callback(cleanupTx))
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new ApprovalFormService(
      prisma as never,
      { uploadPrivateFile: jest.fn() } as never,
      audit as never
    ) as unknown as {
      handleUnlinkedApprovalFormFile(input: {
        businessType: string;
        businessId: string;
        actorUserId: string;
        trigger: string;
        orphanFileId: string;
        reason: "association_failed";
      }): Promise<void>;
    };

    await service.handleUnlinkedApprovalFormFile({
      businessType: "spot_procurement_version",
      businessId: "version-1",
      actorUserId: "material-1",
      trigger: "approval.approve",
      orphanFileId: "file-previous-current",
      reason: "association_failed"
    });

    expect(cleanupTx.fileObject.findFirst).toHaveBeenCalledWith({
      where: { supersedesFileObjectId: "file-previous-current" },
      select: { id: true }
    });
    expect(cleanupTx.fileObject.updateMany).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      cleanupTx,
      expect.objectContaining({
        metadata: expect.objectContaining({
          orphanFileId: "file-previous-current",
          cleanupStatus: "bound_replacement_preserved",
          successorFileId: "file-next"
        })
      })
    );
  });

  it.skip("旧版：Read Committed 交错下不把旧 PDF 指针与新刷新审计拼成当前件", async () => {
    const updatedAt = new Date("2026-07-17T08:00:00.000Z");
    const snapshotToken = {
      approvalInstanceId: "approval-1",
      approvalInstanceUpdatedAt: updatedAt.toISOString(),
      latestActionLogId: "log-1",
      businessUpdatedAt: updatedAt.toISOString(),
      activeExecutionFingerprint: null
    };
    const client = {
      pdfDocument: {
        // 第一条 SELECT 读到并发事务提交前的旧指针。
        findFirst: jest.fn().mockResolvedValue({
          id: "pdf-current",
          fileId: "file-old"
        })
      },
      auditLog: {
        // 第二条 SELECT 读到并发事务已提交的新审计。
        findFirst: jest.fn().mockResolvedValue({
          metadata: {
            pdfDocumentId: "pdf-current",
            newFileId: "file-new",
            sourceSnapshotToken: snapshotToken
          }
        })
      }
    };
    const service = new ApprovalFormService({} as never) as unknown as {
      findCurrentPdfForSnapshot(
        client: unknown,
        businessType: string,
        businessId: string,
        token: typeof snapshotToken
      ): Promise<unknown>;
    };

    await expect(
      service.findCurrentPdfForSnapshot(
        client,
        "spot_procurement_version",
        "version-1",
        snapshotToken
      )
    ).resolves.toBeNull();
  });

  it.skip("旧版：同一事实的幂等重试直接复用当前 PDF，不重复替换文件", async () => {
    const updatedAt = new Date("2026-07-17T08:00:00.000Z");
    const snapshotToken = {
      approvalInstanceId: "approval-1",
      approvalInstanceUpdatedAt: updatedAt.toISOString(),
      latestActionLogId: "log-1",
      businessUpdatedAt: updatedAt.toISOString(),
      activeExecutionFingerprint: null
    };
    const tx = {
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-1",
          updatedAt,
          businessType: "spot_procurement_version",
          businessId: "version-1"
        })
      },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue({ id: "log-1" }) },
      spotProcurementVersion: { findUnique: jest.fn().mockResolvedValue({ updatedAt }) },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue({ id: "pdf-current", fileId: "file-current" })
      },
      auditLog: {
        findFirst: jest.fn().mockResolvedValue({
          metadata: {
            pdfDocumentId: "pdf-current",
            newFileId: "file-current",
            sourceSnapshotToken: snapshotToken
          }
        })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: unknown) => unknown) => callback(tx))
    };
    const files = {
getFileBuffer: jest.fn(async (id: string) => ({ file: { id }, buffer: id.includes("sig") ? PNG_1X1 : await fixturePdf() })), uploadPrivateFile: jest.fn(), linkFileReplacement: jest.fn() };
    const service = new ApprovalFormService(
      prisma as never,
      files as never,
      { record: jest.fn() } as never
    );

    await expect(
      service.refreshLatestForBusiness(
        "spot_procurement_version",
        "version-1",
        "material-1",
        "approval.submit"
      )
    ).resolves.toEqual({ id: "pdf-current", fileId: "file-current" });
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
    expect(files.linkFileReplacement).not.toHaveBeenCalled();
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });
});

function parallelFormFixture() {
  const instance = { id: "parallel-1", businessType: "spot_procurement_version", businessId: "version-1", status: "approval_pending", applicantUserId: "applicant-1", currentNodeIndex: 0, updatedAt: new Date("2026-11-05T00:00:00Z"), frozenNodes: [
    {name: "物资主管", mode: "any", roleKeys: ["material_director"], protocolVersion: 1, executionMode: "parallel", approvedRoleKeys: [] as string[]},
    {name: "项目经理", mode: "any", roleKeys: ["project_manager"], protocolVersion: 1, executionMode: "parallel", approvedRoleKeys: [] as string[]}
  ] };
  const logs: Array<Record<string, unknown>> = [];
  const procurement = { id: "procurement-1", projectId: "project-1", code: "LXCG-001", currentVersionId: "version-1" };
  const prisma = buildPrisma({
    approvalInstance: { findFirst: jest.fn(async () => instance), findUnique: jest.fn(async () => instance) },
    approvalActionLog: { findMany: jest.fn(async () => logs), findFirst: jest.fn(async () => logs.at(-1) ?? null) },
    spotProcurementVersion: { findUnique: jest.fn(async () => ({ id: "version-1", procurementId: "procurement-1", versionNo: 1, reason: "现场补料", requestedArrivalAt: new Date(), totalAmountCents: null })) },
    spotProcurement: { findUnique: jest.fn(async () => procurement) },
    spotProcurementLine: { findMany: jest.fn(async () => []) },
    fileObject: { findUnique: jest.fn(async () => ({ id: "signature-1", objectKey: "signatures/1.png", storageStatus: "active", contentSha256: createHash("sha256").update(PNG_1X1).digest("hex") })) }
  });
  const files = new FileService(prisma as never, {} as never, {read: async () => PNG_1X1} as never);
  const service = new ApprovalFormService(prisma as never, files, {record: async () => ({})} as never,
    {confirmPassword: async () => ({})} as never, {resolveBusinessDownloadAccess: async () => "allowed"} as never);
  return { service, instance, logs, procurement, prisma };
}

it("并联办理中下载当前轮未完成审批单，不读取旧缓存", async () => {
  const { service } = parallelFormFixture();
  const result = await service.renderForDownload("spot_procurement_version", "version-1", "applicant-1", "password", "查看办理进度");
  expect(result.buffer.subarray(0, 5).toString()).toBe("%PDF-");
  expect(result.fileName).toContain("审批未完成");
});

it("并联办理中的非合同流程可下载当前轮审批单：已签显示签字、未签留空并标记未完成", async () => {
  const instance = { id: "pay-round-1", businessType: "payment_request", businessId: "pay-1", status: "in_progress",
    applicantUserId: "user-applicant", currentNodeIndex: 0, updatedAt: new Date("2026-11-05T00:00:00Z"), frozenNodes: [
      { name: "合同部主管", mode: "any", roleKeys: ["contract_director"], protocolVersion: 1, executionMode: "parallel", approvedRoleKeys: [] as string[] },
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"], protocolVersion: 1, executionMode: "parallel", approvedRoleKeys: ["project_manager"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"], protocolVersion: 1, executionMode: "parallel", approvedRoleKeys: [] as string[] },
      { name: "总经理/董事长", mode: "any", roleKeys: ["chairman", "general_manager"], protocolVersion: 1, executionMode: "parallel", approvedRoleKeys: [] as string[] }
    ] };
  const log = { id: "pay-log-1", action: "approve", actorUserId: "manager-1", approvedRoleKey: "project_manager",
    signatureFileIdSnapshot: "sig-1", signatureVersionIdSnapshot: "signature-version-1",
    signatureSha256Snapshot: createHash("sha256").update(PNG_1X1).digest("hex"),
    metadata: { approverName: "项目经理甲" }, createdAt: new Date("2026-11-05T01:00:00Z") };
  const prisma = buildPrisma({
    approvalInstance: { findFirst: jest.fn(async () => instance) },
    approvalActionLog: { findMany: jest.fn(async () => [log]), findFirst: jest.fn(async () => log) },
    user: {
      findMany: jest.fn(async () => [{ id: "user-applicant", name: "申请人甲" }, { id: "manager-1", name: "项目经理甲" }]),
      findUnique: jest.fn(async () => ({ name: "下载人甲", isActive: true }))
    }
  });
  const audit = { record: jest.fn(async () => ({})) };
  const files = {
    assertCanViewApprovalFlow: jest.fn(async () => undefined),
    assertCanDownloadApprovalFormByBusiness: jest.fn(async () => undefined),
    getFileBuffer: jest.fn(async () => ({ buffer: PNG_1X1 })),
    assertApprovalFormArchiveAnchor: jest.fn(async () => undefined)
  };
  const service = new ApprovalFormService(prisma as never, files as never, audit as never,
    { confirmPassword: async () => ({}) } as never);

  await expect(service.downloadAvailability("payment_request", "pay-1", "user-applicant"))
    .resolves.toEqual({ available: true, incomplete: true });
  const result = await service.renderForDownload("payment_request", "pay-1", "user-applicant", "password", "查看办理进度");
  expect(result.fileName).toContain("审批未完成");
  expect(result.buffer.subarray(0, 5).toString()).toBe("%PDF-");
  const rendered = pdfPublicTextItems(result.buffer).map(item => item.text).join("\n");
  expect(rendered).toContain("审批未完成");
  expect(rendered).toContain("项目经理甲");
  expect(rendered).toContain("合同部主管");
  expect(rendered).toContain("财务主管");
  expect(files.assertCanViewApprovalFlow).toHaveBeenCalledWith("payment_request", "pay-1", "user-applicant");
  expect(audit.record).toHaveBeenCalledWith(prisma, expect.objectContaining({
    action: "approval.form.download", metadata: expect.objectContaining({ approvalInstanceId: "pay-round-1", incomplete: true })
  }));
});

it("并联费用办理中按原职责留空、保留已签证据并只对当前轮授权", async () => {
  const instance = { id: "expense-round-1", businessType: "expense_claim", businessId: "claim-1", status: "in_progress",
    applicantUserId: "user-applicant", currentNodeIndex: 0, updatedAt: new Date("2026-11-05T00:00:00Z"), frozenNodes: [
      { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"], protocolVersion: 1, executionMode: "parallel", approvedRoleKeys: [] },
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"], protocolVersion: 1, executionMode: "parallel", approvedRoleKeys: ["project_manager"] },
      { name: "总经理/董事长", mode: "any", roleKeys: ["general_manager", "chairman"], protocolVersion: 1, executionMode: "parallel", approvedRoleKeys: [] }
    ] };
  const log = { id: "expense-log-1", action: "approve", actorUserId: "manager", approvedRoleKey: "project_manager",
    signatureFileIdSnapshot: "current-signature", signatureVersionIdSnapshot: "signature-version-1",
    signatureSha256Snapshot: createHash("sha256").update(PNG_1X1).digest("hex"), metadata: { approverName: "项目经理原签批人甲" },
    comment: "原签批意见", createdAt: new Date("2026-11-05T01:00:00Z") };
  const claim = { code: "BX-1", claimType: "reimbursement", status: "approval_pending", approvalInstanceId: instance.id,
    voidedAt: null, reason: "隔离申请", requestedAmountCents: 100n, loanOffsetAmountCents: 0n, companyPayableAmountCents: 100n };
  const prisma = buildPrisma({
    approvalInstance: { findFirst: jest.fn(async () => instance) },
    approvalActionLog: { findMany: jest.fn(async () => [log]), findFirst: jest.fn(async () => log) },
    expenseClaim: { findUnique: jest.fn(async () => claim) },
    expenseClaimLine: { findMany: jest.fn(async () => []) }
  });
  const files = {
    assertCanDownloadApprovalFormByBusiness: jest.fn(async () => { throw new BadRequestException("当前业务尚未完成审批，暂不能下载审批单"); }),
    getFileBuffer: jest.fn(async () => ({ buffer: PNG_1X1 }))
  };
  const audit = { record: jest.fn() };
  const progress = { detail: jest.fn(async (_id: string, actorId: string) => {
    if (actorId !== "pending-approver") throw new NotFoundException("审批流程不存在或无权查看");
  }) };
  const service = new ApprovalFormService(prisma as never, files as never, audit as never,
    { confirmPassword: async () => ({}) } as never, undefined, progress as never);

  await expect(service.downloadAvailability("expense_claim", "claim-1", "pending-approver"))
    .resolves.toEqual({ available: true, incomplete: true });
  await expect(service.downloadAvailability("expense_claim", "claim-1", "pending-approver", "old-round"))
    .resolves.toEqual({ available: false });
  await expect(service.renderForDownload("expense_claim", "claim-1", "pending-approver", "password", "查看旧轮次", "old-round"))
    .rejects.toThrow("该费用审批轮已失效");
  expect(files.getFileBuffer).not.toHaveBeenCalled();
  expect(audit.record).not.toHaveBeenCalled();
  const result = await service.renderForDownload("expense_claim", "claim-1", "pending-approver", "password", "查看办理进度", instance.id);
  expect(result.fileName).toContain("审批未完成");
  expect(await PDFDocument.load(result.buffer)).toBeDefined();
  const rendered = pdfPublicTextItems(result.buffer).map(item => item.text).join("\n");
  expect(rendered).toContain("费用报销单");
  expect(rendered).toContain("审批中");
  expect(rendered).toContain("总经理/董事长");
  expect(rendered).toContain("原签批意见");
  expect(rendered.indexOf("综合部主管")).toBeLessThan(rendered.indexOf("项目经理原签批人甲"));
  expect(rendered.indexOf("项目经理原签批人甲")).toBeLessThan(rendered.indexOf("总经理/董事长"));
  expect(files.getFileBuffer.mock.calls).toEqual([["current-signature"]]);
  expect(prisma.pdfDocument.findFirst).not.toHaveBeenCalled();
  expect(progress.detail).toHaveBeenCalledWith(instance.id, "pending-approver", true);
  expect(audit.record).toHaveBeenCalledWith(prisma, expect.objectContaining({
    action: "approval.form.download", metadata: expect.objectContaining({ approvalInstanceId: instance.id, incomplete: true })
  }));

  await expect(service.downloadAvailability("expense_claim", "claim-1", "unrelated")).resolves.toEqual({ available: false });
  await expect(service.renderForDownload("expense_claim", "claim-1", "unrelated", "password", "查看办理进度"))
    .rejects.toThrow(NotFoundException);
  claim.approvalInstanceId = "new-round";
  await expect(service.downloadAvailability("expense_claim", "claim-1", "pending-approver")).resolves.toEqual({ available: false });
  await expect(service.renderForDownload("expense_claim", "claim-1", "pending-approver", "password", "查看办理进度"))
    .rejects.toThrow(NotFoundException);
  expect(audit.record).toHaveBeenCalledTimes(1);
});

it("串联费用办理中放开带水印预览/下载并校验进度读权", async () => {
  const instance = { id: "expense-round-1", businessType: "expense_claim", businessId: "claim-1", status: "in_progress",
    frozenNodes: [{ name: "项目经理", mode: "any", roleKeys: ["project_manager"] }] };
  const prisma = buildPrisma({
    approvalInstance: { findFirst: jest.fn(async () => instance) },
    expenseClaim: { findUnique: jest.fn(async () => ({ status: "approval_pending", voidedAt: null, approvalInstanceId: instance.id })) },
    approvalActionLog: { findMany: jest.fn(async () => []) }
  });
  const files = {
    assertCanDownloadApprovalFormByBusiness: jest.fn(async () => { throw new BadRequestException("当前业务尚未完成审批，暂不能下载审批单"); })
  };
  const progress = { detail: jest.fn().mockResolvedValue({ id: instance.id }) };
  const service = new ApprovalFormService(prisma as never, files as never, undefined, undefined, undefined, progress as never);

  await expect(service.downloadAvailability("expense_claim", "claim-1", "user-applicant")).resolves.toEqual({ available: true, incomplete: true });
  expect(progress.detail).toHaveBeenCalledWith(instance.id, "user-applicant", true);
});

it("并联最终审批单按职责冻结逆序签字，个人签名后来变化不改已有签字", async () => {
  const { service, instance, logs } = parallelFormFixture();
  instance.status = "approved";
  for (const node of instance.frozenNodes) node.approvedRoleKeys = [...node.roleKeys];
  for (const [index, role] of ["project_manager", "material_director"].entries()) logs.push({
    id: `log-${index}`, action: "approve", actorUserId: `user-${role}`, approvedRoleKey: role,
    signatureFileIdSnapshot: "signature-1", signatureVersionIdSnapshot: `frozen-${role}`, signatureSha256Snapshot: createHash("sha256").update(PNG_1X1).digest("hex"),
    metadata: {approverName: role === "project_manager" ? "原项目经理" : "原物资主管"}, createdAt: new Date("2026-11-05T00:00:00Z")
  });
  const result = await service.renderForDownload("spot_procurement_version", "version-1", "applicant-1", "password", "核对最终职责签字");
  expect(result.buffer.subarray(0, 5).toString()).toBe("%PDF-");
  expect(result.fileName).not.toContain("审批未完成");
});

it.each(["missing", "duplicate", "unknown"])("并联签字%s时公开下载拒绝替代完整职责证明", async (kind) => {
  const { service, instance, logs } = parallelFormFixture();
  instance.status = "approved";
  instance.frozenNodes[0].approvedRoleKeys = ["material_director"];
  instance.frozenNodes[1].approvedRoleKeys = ["project_manager"];
  if (kind !== "missing") {
    for (const role of kind === "duplicate" ? ["material_director", "material_director"] : ["chairman"]) logs.push({
      id: `log-${logs.length}`, action: "approve", actorUserId: "actor-1", approvedRoleKey: role, createdAt: new Date()
    });
  }
  await expect(service.renderForDownload("spot_procurement_version", "version-1", "applicant-1", "password", "核对签字")).rejects.toThrow(/并联/);
});

it("旧轮公开下载在后台拒绝，不会重用已生成PDF", async () => {
  const { service, procurement } = parallelFormFixture();
  procurement.currentVersionId = "version-2";
  await expect(service.renderForDownload("spot_procurement_version", "version-1", "applicant-1", "password", "旧链接")).rejects.toThrow("该审批轮已失效");
});

it("未知并联协议版本不能回退为旧串联证明", async () => {
  const {service, instance} = parallelFormFixture();
  instance.frozenNodes[0].protocolVersion = 2;
  await expect(service.renderForDownload("spot_procurement_version", "version-1", "applicant-1", "password", "核验协议")).rejects.toThrow("审批职责协议版本无效");
});


function pdfDutyCoordinates(buffer: Buffer) {
  const items = pdfPublicTextItems(buffer);
  const duty = (word: string) => {
    const item = items.find(item => item.x < 100 && item.text.includes(word));
    if (!item) throw new Error(`PDF缺少冻结职责文字：${word}`);
    return {page: item.page, x: item.x, y: item.y};
  };
  const managerSigner = items.find(item => item.x >= 100 && item.text.includes("原项目经理"));
  return {materials: duty("物资"), manager: duty("项目经理"), managerSigner: managerSigner ? {page: managerSigner.page, x: managerSigner.x, y: managerSigner.y} : null};
}

it("公开PDF在空白、经理先签、全签时固定同一职责次序和签字位置", async () => {
  const {service, instance, logs} = parallelFormFixture();
  const downloadWithItems = async () => {
    const buffer = (await service.renderForDownload("spot_procurement_version", "version-1", "applicant-1", "password", "核对冻结签字位置")).buffer;
    return { coords: pdfDutyCoordinates(buffer), text: pdfPublicTextItems(buffer).map(item => item.text).join("") };
  };
  const empty = (await downloadWithItems()).coords;
  instance.frozenNodes[1].approvedRoleKeys = ["project_manager"];
  const longComment = `${"同意，原需求与材料清单核对无误。".repeat(12)}尾段完整保留`;
  const sign = (role: string) => ({id: `log-${role}`, action: "approve", actorUserId: `user-${role}`, approvedRoleKey: role,
    signatureFileIdSnapshot: "signature-1", signatureVersionIdSnapshot: `frozen-${role}`, signatureSha256Snapshot: createHash("sha256").update(PNG_1X1).digest("hex"),
    comment: longComment, metadata: {approverName: role === "project_manager" ? "原项目经理" : "原物资主管"}, createdAt: new Date("2026-11-05T00:00:00Z")});
  logs.push(sign("project_manager"));
  const partialRes = await downloadWithItems();
  const partial = partialRes.coords;
  expect(partial.materials.y).toBeGreaterThan(partial.manager.y);
  expect(partial.materials).toEqual(empty.materials);
  expect(partial.manager.page).toBe(empty.manager.page);
  expect(partial.manager.x).toBe(empty.manager.x);
  expect(partial.managerSigner).not.toBeNull();
  expect(partialRes.text).toContain("尾段完整保留");
  instance.status = "approved";
  instance.frozenNodes[0].approvedRoleKeys = ["material_director"];
  logs.push(sign("material_director"));
  const finalRes = await downloadWithItems();
  const final = finalRes.coords;
  expect(final.materials.y).toBeGreaterThan(final.manager.y);
  expect(final.materials.x).toBe(empty.materials.x);
  expect(final.manager.x).toBe(empty.manager.x);
  expect(final.managerSigner).not.toBeNull();
  expect(finalRes.text).toContain("尾段完整保留");
});


it.each([false, true])("零采公开审批PDF未知资料待确定、旧已知资料保留（known=%s）", async known => {
  const {service, prisma} = parallelFormFixture();
  Object.assign(prisma, {
    spotProcurementVersion: {findUnique: jest.fn(async () => ({id: "version-1", procurementId: "procurement-1", versionNo: 1, reason: "现场补料", requestedArrivalAt: known ? new Date("2026-07-18T00:00:00Z") : null, totalAmountCents: null,
      applicationDepartmentSnapshot: "工程部", applicationNameSnapshot: "申请人", purchaserDepartmentNameSnapshot: "物资部", purchaserNameSnapshot: "采购人"}))},
    spotProcurementLine: {findMany: jest.fn(async () => [{id: "line-1", sortOrder: 1, materialName: "扎丝", specification: "规格甲", quantity: known ? new Prisma.Decimal("12.3456") : null, unit: known ? "米" : null, note: null}])}
  });
  const result = await service.renderForDownload("spot_procurement_version", "version-1", "applicant-1", "password", "核对申请未知值");
  const document = await PDFDocument.load(result.buffer);
  expect(document.getPageCount()).toBe(1);
  expect(document.getPage(0).getWidth()).toBeCloseTo(595.28, 1);
  expect(document.getPage(0).getHeight()).toBeCloseTo(419.53, 1);
  const items = pdfPublicTextItems(result.buffer);
  const text = items.map(item => item.text).join("\n");
  expect(text).toContain("扎丝");
  expect(text).toContain("规格甲");
  if (known) {
    expect(text).toContain("12.3456"); expect(text).toContain("2026-07-18"); expect(text).toContain("米");
    expect(text).not.toContain("待确定");
  } else {
    expect(items.filter(item => item.text === "待确定")).toHaveLength(3);
    expect(text).not.toMatch(/null|undefined|NaN/u);
  }
  const directory = mkdtempSync(resolve(tmpdir(), "jg-task19-public-pdf-"));
  writeFileSync(resolve(directory, known ? "known.pdf" : "unknown.pdf"), result.buffer);
  writeFileSync(resolve(directory, "text-items.json"), JSON.stringify({known, items, sha256: createHash("sha256").update(result.buffer).digest("hex")}, null, 2));
  console.info(`TASK19_PUBLIC_PDF_ARTIFACT=${directory}`);
});

function pendingContractApprovalFixture() {
  const documentContentFingerprint = "a".repeat(64);
  const version = { id: "version-1", contractId: "contract-1", status: "in_approval",
    numericProtocolVersion: 2, draftRevision: 3, documentContentRevision: 2, documentContentFingerprint,
    amountCents: 12300n, amountYuan: new Prisma.Decimal("123.0001"), versionNo: 1, updatedAt: new Date("2026-11-05") };
  const instance = { id: "contract-round-1", businessType: "contract_version", flowType: "contract.approve",
    businessId: version.id, status: "in_progress", applicantUserId: "applicant-1", updatedAt: version.updatedAt,
    frozenNodes: [
      { name: "合同部主管", mode: "any", roleKeys: ["contract_director"], roleScopesByRole: { contract_director: "global" },
        protocolVersion: 1, executionMode: "parallel", approvedRoleKeys: [], submissionSnapshot: { submissionProtocolVersion: 2, contractVersionId: version.id,
          documentContentRevision: version.documentContentRevision, documentContentFingerprint, draftRevision: version.draftRevision,
          applicantUserId: "applicant-1", formalCode: "HT-2026-001", amountYuan: "123.0001",
          draftData: { contractName: "冻结合同" },
          signingIdentity: { relationship: "outside", downstream: { partySnapshotId: "downstream" } },
          versionFacts: { versionNo: 1, affiliateNameSnapshot: "冻结签约企业" },
          parties: [{ id: "downstream", roleKey: "party_a", snapshot: { name: "冻结对方单位" } },
            { id: "enterprise", roleKey: "party_b", snapshot: { name: "冻结签约企业" } }] } },
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"], roleScopesByRole: { project_manager: "project" },
        protocolVersion: 1, executionMode: "parallel", approvedRoleKeys: ["project_manager"] },
      { name: "物资部主管", mode: "any", roleKeys: ["material_director"], roleScopesByRole: { material_director: "global" },
        protocolVersion: 1, executionMode: "parallel", approvedRoleKeys: [] }
    ]
  };
  const log = { id: "approval-1", action: "approve", actorUserId: "manager-1", approvedRoleKey: "project_manager",
    signatureFileIdSnapshot: "signature-1", signatureVersionIdSnapshot: "frozen-1", signatureSha256Snapshot: createHash("sha256").update(PNG_1X1).digest("hex"),
    metadata: { approverName: "经理甲" }, createdAt: new Date("2026-11-05") };
  const prisma = buildPrisma({
    approvalInstance: { findFirst: jest.fn(async () => instance) },
    approvalActionLog: { findFirst: jest.fn(async (): Promise<typeof log | null> => log), findMany: jest.fn(async () => [log]) },
    contractVersion: { findUnique: jest.fn(async () => version) },
    contract: { findUnique: jest.fn(async () => ({ id: version.contractId, projectId: "project-1", ownerUserId: "applicant-1", code: "HT-2026-001", name: "合同", counterparty: "对方单位" })) },
    fileObject: { findUnique: jest.fn(async () => ({ id: "signature-1", objectKey: "signatures/1.png", storageStatus: "active", contentSha256: log.signatureSha256Snapshot })) },
    user: { findUnique: jest.fn(async () => ({ name: "下载人甲", isActive: true })), findMany: jest.fn(async () => [{ id: "applicant-1", name: "经办人甲" }]) }
  });
  const read = jest.fn(async () => PNG_1X1);
  const audit = { record: jest.fn(async () => ({})) };
  const files = new FileService(prisma as never, {} as never, { read } as never);
  const service = new ApprovalFormService(prisma as never, files, audit as never, { confirmPassword: async () => ({}) } as never);
  const download = () => service.renderForDownload("contract_version", version.id, "applicant-1", "password", "核对当前审批轮");
  return { service, version, instance, prisma, audit, read, download };
}

it("旧合同并联待审审批单只用旧版冻结事实和经核验的原签名", async () => {
  const { service, version, instance, prisma, audit, read, download } = pendingContractApprovalFixture();
  Object.assign(version, { numericProtocolVersion: 1, signingSubjectType: "our_company", companyEntityNameSnapshot: "原签约公司", companyEntityIdSnapshot: "our-company",
    amountLimitType: "capped", draftData: { contractName: "旧轮冻结名称", partyValues: { party_b: "原签约对方" } } });
  const marker = { mode: "any", protocolVersion: 1, executionMode: "parallel", legacyContractCutover: true,
    originatorUserIds: ["applicant-1"] };
  Object.assign(instance, { frozenNodes: [
    { ...marker, name: "项目经理", roleKeys: ["project_manager"], roleScopesByRole: { project_manager: "project" },
      candidateUserIdsByRole: { project_manager: ["manager-1"] }, approvedRoleKeys: ["project_manager"] },
    { ...marker, name: "董事长/总经理", roleKeys: ["chairman", "general_manager"],
      roleScopesByRole: { chairman: "global", general_manager: "global" },
      candidateUserIdsByRole: { chairman: ["chairman-1"], general_manager: [] }, approvedRoleKeys: [] }
  ] });
  Object.assign(prisma.approvalInstance, { findMany: jest.fn().mockResolvedValue([{ id: instance.id }]) });
  Object.assign(prisma, { handwrittenSignatureVersion: { findUnique: jest.fn().mockResolvedValue({
    source: "canvas", userId: "manager-1", fileId: "signature-1", contentSha256: createHash("sha256").update(PNG_1X1).digest("hex")
  }) } });
  await expect(service.downloadAvailability("contract_version", version.id, "applicant-1"))
    .resolves.toEqual({ available: true, incomplete: true });
  const result = await download();
  expect(result.fileName).toBe("《旧轮冻结名称》-合同审批单.pdf");
  const rendered = pdfPublicTextItems(result.buffer).map(item => item.text).join("\n");
  for (const text of ["审批未完成", "经理甲", "董事长/总经理", "旧轮冻结名称", "原签约对方", "原签约公司", "123.00"]) {
    expect(rendered).toContain(text);
  }
  expect(read).toHaveBeenCalledTimes(1);
  expect(prisma.pdfDocument.findFirst).not.toHaveBeenCalled();
  expect(audit.record).toHaveBeenCalledWith(prisma, expect.objectContaining({
    action: "approval.form.download", metadata: expect.objectContaining({ approvalInstanceId: instance.id, incomplete: true })
  }));
  prisma.position.findMany.mockResolvedValue([{ id: "chairman-position", key: "chairman" }]);
  prisma.userPosition.findMany.mockImplementation(async ({ where }) => where.projectId === null ? [{ positionId: "chairman-position" }] : []);
  await expect(service.renderForDownload("contract_version", version.id, "other-chairman", "password", "核对当前轮"))
    .rejects.toMatchObject({ status: 403 });
  expect(read).toHaveBeenCalledTimes(1);
  read.mockResolvedValueOnce(Buffer.from("原签字字节已损坏"));
  await expect(download()).rejects.toMatchObject({ status: 400 });
  expect(audit.record).toHaveBeenCalledTimes(1);
  read.mockImplementationOnce(async () => {
    Object.assign(version, { updatedAt: new Date("2026-11-06T00:00:00Z"), draftData: { contractName: "并发变更" } });
    return PNG_1X1;
  });
  await expect(download()).rejects.toMatchObject({ status: 409 });
  expect(audit.record).toHaveBeenCalledTimes(1);
});

it("在合同审批单展示清单总额、特别约定与冻结的资质附件名称", async () => {
  const { instance, version, download } = pendingContractApprovalFixture();
  Object.assign(instance.frozenNodes[0].submissionSnapshot!, {
    bodySource: "rich_html_pdf",
    richBodyDocumentMeta: { revision: version.documentContentRevision, contentSha256: version.documentContentFingerprint },
    files: [{ fileId: "body-pdf", mimeType: "application/pdf", contentSha256: "b".repeat(64), sizeBytes: 100 }],
    draftData: {
      contractName: "冻结合同", simpleForm: { contractName: "新工作台合同", extraClausesText: "双方以实测验收" },
      notionBill: { rows: [{ id: "steel", cells: { name: "钢材", quantity: 2, unitPrice: 7.5 } }] }
    },
    qualificationFiles: [{ fileId: "qualification", originalName: "资质证书.pdf" }]
  });
  const result = await download();
  expect(result.fileName).toBe("《新工作台合同》-合同审批单.pdf");
  const rendered = pdfPublicTextItems(result.buffer).map(item => item.text).join("\n");
  for (const text of ["双方以实测验收", "15.00", "资质证书.pdf"]) expect(rendered).toContain(text);
});

it.each(["legacy_docx", "rich_html_pdf"])("新版合同公开下载只读取当前审批中的已同意签名（%s）", async bodySource => {
  const { service, version, instance, prisma, audit, read, download } = pendingContractApprovalFixture();
  if (bodySource === "rich_html_pdf") {
    Object.assign(instance.frozenNodes[0].submissionSnapshot!, {
      bodySource, richBodyDocumentMeta: { revision: version.documentContentRevision, contentSha256: version.documentContentFingerprint },
      files: [{ fileId: "body-pdf", mimeType: "application/pdf", contentSha256: "b".repeat(64), sizeBytes: 100 }]
    });
  }
  await expect(service.downloadAvailability("contract_version", version.id, "applicant-1")).resolves.toEqual({ available: true, incomplete: true });
  const result = await download();
  expect(result.buffer.subarray(0, 5).toString()).toBe("%PDF-");
  expect(result.fileName).toBe("《冻结合同》-合同审批单.pdf");
  const rendered = pdfPublicTextItems(result.buffer).map(item => item.text).join("\n");
  expect(rendered).toContain("审批未完成");
  expect(rendered).toContain("合同部主管");
  expect(rendered).toContain("经理甲");
  expect(rendered).toContain("123.0001");
  expect(rendered).toContain("冻结合同");
  expect(rendered).toContain("冻结对方单位");
  expect(rendered).toContain("冻结签约企业");
  expect(rendered).toContain("表外");
  expect(read).toHaveBeenCalledTimes(1);
  expect(prisma.pdfDocument.findFirst).not.toHaveBeenCalled();
  expect(audit.record).toHaveBeenCalledWith(prisma, expect.objectContaining({
    action: "approval.form.download", metadata: expect.objectContaining({ approvalInstanceId: "contract-round-1", incomplete: true })
  }));
});

it("新版合同渲染中撤回会停止返回审批单，旧轮没有成功下载审计", async () => {
  const { service, version, instance, audit, read, download } = pendingContractApprovalFixture();
  read.mockImplementationOnce(async () => {
    instance.status = "withdrawn";
    version.status = "draft";
    return PNG_1X1;
  });
  await expect(download()).rejects.toThrow(/变化/);
  await expect(service.downloadAvailability("contract_version", version.id, "applicant-1")).resolves.toEqual({ available: false });
  expect(audit.record).not.toHaveBeenCalled();
});

it("账号停用后当前轮审批单的能力和下载均关闭，签名文件未被读取", async () => {
  const { service, version, prisma, audit, read, download } = pendingContractApprovalFixture();
  prisma.user.findUnique.mockResolvedValue({ name: "下载人甲", isActive: false });
  await expect(service.downloadAvailability("contract_version", version.id, "applicant-1")).resolves.toEqual({ available: false });
  await expect(download()).rejects.toThrow("当前账号无权下载该合同审批单");
  expect(read).not.toHaveBeenCalled();
  expect(audit.record).not.toHaveBeenCalled();
});

it("重提后的新版合同仅返回新轮审批单，旧轮签名不进入新PDF", async () => {
  const { version, instance, prisma, audit, read, download } = pendingContractApprovalFixture();
  await download();
  instance.id = "contract-round-2";
  instance.frozenNodes[1].approvedRoleKeys = [];
  const snapshot = instance.frozenNodes[0].submissionSnapshot!;
  snapshot.documentContentRevision = ++version.documentContentRevision;
  snapshot.draftRevision = ++version.draftRevision;
  snapshot.draftData.contractName = "新轮合同";
  prisma.approvalActionLog.findFirst.mockResolvedValue(null);
  prisma.approvalActionLog.findMany.mockResolvedValue([]);
  const result = await download();
  const rendered = pdfPublicTextItems(result.buffer).map(item => item.text).join("\n");
  expect(rendered).toContain("新轮合同");
  expect(rendered).not.toContain("经理甲");
  expect(read).toHaveBeenCalledTimes(1);
  expect(audit.record).toHaveBeenLastCalledWith(prisma, expect.objectContaining({
    metadata: expect.objectContaining({ approvalInstanceId: "contract-round-2", incomplete: true })
  }));
});


it("物资主管查看合同审批中PDF须持冻结职责指定的公司岗位", async () => {
  const { service, version, prisma, read } = pendingContractApprovalFixture();
  const actor = "materials-1";
  const availability = () => service.downloadAvailability("contract_version", version.id, actor);
  const download = () => service.renderForDownload("contract_version", version.id, actor, "password", "核对当前轮");
  prisma.position.findMany.mockResolvedValue([{ id: "material-director-position", key: "material_director" }]);
  const assignment = { positionId: "material-director-position" };
  const allowAt = (scope: string | null) => {
    prisma.userPosition.findMany.mockImplementation(async ({ where }) => where.projectId === scope ? [assignment] : []);
  };
  allowAt("project-1");
  await expect(availability()).resolves.toEqual({ available: false });
  await expect(download()).rejects.toThrow("当前账号无权下载该合同审批单");
  expect(read).not.toHaveBeenCalled();
  prisma.projectMember.findMany.mockResolvedValue([{ positionKey: "contract_staff" }]);
  await expect(availability()).resolves.toEqual({ available: true, incomplete: true });
  expect((await download()).fileName).toBe("《冻结合同》-合同审批单.pdf");
  prisma.projectMember.findMany.mockResolvedValue([]);
  allowAt(null);
  await expect(availability()).resolves.toEqual({ available: true, incomplete: true });
  expect((await download()).fileName).toBe("《冻结合同》-合同审批单.pdf");
});


it("新版合同审批单HTTP明确禁止缓存，并校验已签项目职责的现行范围", async () => {
  const { service, version, prisma, audit } = pendingContractApprovalFixture();
  prisma.projectMember.findMany.mockResolvedValue([{ positionKey: "project_manager" }]);
  const module = await Test.createTestingModule({
    controllers: [ApprovalFormController],
    providers: [{ provide: ApprovalFormService, useValue: service }]
  }).compile();
  const app = module.createNestApplication({ logger: false });
  app.use((request: { user?: unknown }, _response: unknown, next: () => void) => {
    request.user = { id: "manager-1" };
    next();
  });
  try {
    await app.listen(0, "127.0.0.1");
    const base = `${await app.getUrl()}/approval-forms/contract_version/${version.id}`;
    const capability = await fetch(`${base}/capability`);
    expect(capability.headers.get("Cache-Control")).toBe("no-store");
    expect(await capability.json()).toEqual({ available: true, incomplete: true });
    const download = () => fetch(`${base}/download`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmationPassword: "password", downloadReason: "核对当前轮" })
    });
    const pdf = await download();
    expect(pdf.ok).toBe(true);
    expect(pdf.headers.get("Cache-Control")).toBe("no-store");
    expect(pdf.headers.get("Content-Type")).toContain("application/pdf");
    expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString()).toBe("%PDF-");
    prisma.projectMember.findMany.mockResolvedValue([]);
    expect(await (await fetch(`${base}/capability`)).json()).toEqual({ available: false });
    expect((await download()).status).toBe(403);
    expect(audit.record).toHaveBeenCalledTimes(1);
  } finally {
    await app.close();
  }
});

it("表外/对上合同并联审批支持办理中与审批通过后的审批单PDF下载", async () => {
  const sigSha = createHash("sha256").update(PNG_1X1).digest("hex");
  const instance = {
    id: "ext-round-1",
    businessType: "external_contract_application",
    businessId: "ext-app-1",
    flowType: "external_contract_outside",
    status: "in_progress",
    applicantUserId: "staff-1",
    currentNodeIndex: 0,
    updatedAt: new Date("2026-12-14T02:00:00Z"),
    frozenNodes: [
      {
        name: "合同部主管", mode: "any", roleKeys: ["contract_director"],
        protocolVersion: 1, executionMode: "parallel", approvedRoleKeys: [] as string[]
      },
      {
        name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"],
        protocolVersion: 1, executionMode: "parallel", approvedRoleKeys: ["chairman"]
      }
    ]
  };
  const logChairman = {
    id: "ext-log-1", action: "approve", actorUserId: "chairman-1", approvedRoleKey: "chairman",
    representedUserId: "chairman-1",
    signatureFileIdSnapshot: "sig-1", signatureVersionIdSnapshot: "sv-1",
    signatureSha256Snapshot: sigSha,
    metadata: { approverName: "董事长李", nodeIndex: 1 },
    comment: "已知晓风险，同意",
    createdAt: new Date("2026-12-14T02:05:00Z")
  };
  const logDirector = {
    id: "ext-log-2", action: "approve", actorUserId: "director-1", approvedRoleKey: "contract_director",
    representedUserId: "director-1",
    signatureFileIdSnapshot: "sig-2", signatureVersionIdSnapshot: "sv-2",
    signatureSha256Snapshot: sigSha,
    metadata: { approverName: "合同主管王", nodeIndex: 0 },
    comment: "同意",
    createdAt: new Date("2026-12-14T02:10:00Z")
  };
  let activeLogs = [logChairman];
  const prisma = buildPrisma({
    approvalInstance: {
      findFirst: jest.fn(async () => instance),
      findUnique: jest.fn(async () => instance)
    },
    approvalActionLog: {
      findMany: jest.fn(async () => activeLogs),
      findFirst: jest.fn(async () => activeLogs[0] ?? null)
    },
    externalContractApplication: {
      findUniqueOrThrow: jest.fn(async () => ({
        id: "ext-app-1",
        projectId: "proj-1",
        applicationCode: "BW-2026-011",
        applicationType: "outside",
        contractName: "钢筋表外采购合同",
        paperContractNumber: null,
        affiliateNameSnapshot: "测试施工企业",
        counterpartyName: "华东钢材有限公司",
        amountNature: "fixed",
        amountCents: 5000000n,
        summary: "钢筋采购",
        applicantUserId: "staff-1"
      }))
    },
    project: {
      findUniqueOrThrow: jest.fn(async () => ({ name: "测试项目A" }))
    },
    user: {
      findMany: jest.fn(async () => [
        { id: "staff-1", name: "合同专员张" },
        { id: "chairman-1", name: "董事长李" },
        { id: "director-1", name: "合同主管王" }
      ]),
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
        name: where.id === "staff-1" ? "合同专员张" : "下载人",
        isActive: true
      }))
    }
  });
  const audit = { record: jest.fn(async () => ({})) };
  const storedFiles = new Map<string, Buffer>();
  const files = {
    assertCanViewApprovalFlow: jest.fn(async () => undefined),
    assertCanDownloadApprovalFormByBusiness: jest.fn(async () => undefined),
    uploadPrivateFile: jest.fn(async (input: { buffer: Buffer }) => {
      const id = `stored-pdf-${storedFiles.size + 1}`;
      storedFiles.set(id, input.buffer);
      storedFiles.set("file-1", input.buffer);
      return { id, contentSha256: createHash("sha256").update(input.buffer).digest("hex") };
    }),
    getFileBuffer: jest.fn(async (fileId: string) => ({
      buffer: storedFiles.get(fileId) ?? PNG_1X1
    })),
    assertApprovalFormArchiveAnchor: jest.fn(async () => undefined)
  };
  const service = new ApprovalFormService(prisma as never, files as never, audit as never, {
    confirmPassword: async () => ({})
  } as never);

  // 1. In-progress parallel external contract approval form
  await expect(service.downloadAvailability("external_contract_application", "ext-app-1", "staff-1"))
    .resolves.toEqual({ available: true, incomplete: true });
  const pendingPdf = await service.renderForDownload(
    "external_contract_application",
    "ext-app-1",
    "staff-1",
    "password",
    "核对并联进度"
  );
  expect(pendingPdf.fileName).toContain("审批未完成");
  expect(pendingPdf.buffer.subarray(0, 5).toString()).toBe("%PDF-");

  // 2. Approved parallel external contract formal approval form
  instance.status = "approved";
  instance.frozenNodes[0].approvedRoleKeys = ["contract_director"];
  activeLogs = [logChairman, logDirector];
  await expect(service.downloadAvailability("external_contract_application", "ext-app-1", "staff-1"))
    .resolves.toEqual({ available: true });
  const formalPdf = await service.renderForDownload(
    "external_contract_application",
    "ext-app-1",
    "staff-1",
    "password",
    "归档留存"
  );
  expect(formalPdf.fileName).not.toContain("审批未完成");
  expect(formalPdf.buffer.subarray(0, 5).toString()).toBe("%PDF-");
});

it("P0-5 & P1-6: 表外合同付款审批表正确解析施工企业付款方、表外付款类型/事由与乙方开户行账号，无付款方式时回退短横线", async () => {
  const directRows = buildProjectPaymentApprovalRows({
    payment: {
      sourceType: "affiliate_direct_payment",
      paymentMatter: "表外水电分包进度直接付款需求",
      requestedAmountCents: 320_000n
    },
    applicantName: "经办人甲",
    companyName: "中铁建设施工企业",
    contract: {
      code: "BW-2026-001",
      name: "表外水电分包合同",
      counterparty: "成都水电安装公司"
    },
    payeeBankName: "中国建设银行成都分行",
    payeeBankAccount: "51050140610800001234"
  });

  expect(directRows.find((r) => r.label === "付款主体")?.value).toBe("中铁建设施工企业");
  expect(directRows.find((r) => r.label === "付款类型")?.value).toBe("表外合同直接付款");
  expect(directRows.find((r) => r.label === "付款事由")?.value).toBe("表外水电分包进度直接付款需求");
  expect(directRows.find((r) => r.label === "付款方式")?.value).toBe("—");
  expect(directRows.find((r) => r.label === "开户银行")?.value).toBe("中国建设银行成都分行");
  expect(directRows.find((r) => r.label === "银行账号")?.value).toBe("51050140610800001234");

  const settlementFactRows = buildProjectPaymentApprovalRows({
    payment: {
      sourceType: "affiliate_settlement_fact",
      paymentMatter: "第三期表外结算款",
      requestedAmountCents: 500_000n
    },
    applicantName: "经办人乙",
    companyName: "中铁建设施工企业",
    contract: {
      code: "BW-2026-002",
      name: "表外钢筋合同",
      counterparty: "宏达钢材公司"
    },
    settlement: { code: null, periodLabel: "2026-10" },
    paymentMethod: "bank_transfer"
  });
  expect(settlementFactRows.find((r) => r.label === "付款类型")?.value).toBe("表外合同已确认结算");
  expect(settlementFactRows.find((r) => r.label === "付款事由")?.value).toBe("2026-10 结算付款（第三期表外结算款）");
  expect(settlementFactRows.find((r) => r.label === "付款方式")?.value).toBe("银行转账");
  expect(settlementFactRows.find((r) => r.label === "开户银行")?.value).toBe("—");
  expect(settlementFactRows.find((r) => r.label === "银行账号")?.value).toBe("—");

  // Full ApprovalFormService resolveCompanyName + buildSummary for in-system affiliate contract (contractId != null)
  const prisma = buildPrisma({
    paymentRequest: {
      findUnique: jest.fn(async () => ({
        id: "pay-aff-1",
        code: "FK-BW-001",
        projectId: "project-1",
        contractId: "contract-aff-1",
        contractVersionId: "cv-aff-1",
        settlementId: null,
        paymentTermsVersionId: null,
        paymentTermsStageId: null,
        affiliateContractFactId: null,
        affiliateSettlementFactId: null,
        sourceType: "affiliate_direct_payment",
        paymentSubjectType: "affiliate",
        paymentMatter: "表外主体施工进度款",
        requestedAmountCents: 450_000n,
        approvedAmountCents: 450_000n,
        createdAt: new Date("2026-12-10T00:00:00.000Z"),
        dueDate: new Date("2026-12-20T00:00:00.000Z")
      })),
      findMany: jest.fn(async () => [])
    },
    project: { findUnique: jest.fn(async () => ({ id: "project-1", name: "示范项目" })) },
    contract: {
      findUnique: jest.fn(async () => ({
        id: "contract-aff-1",
        code: "HT-BW-001",
        name: "表外土建劳务合同",
        counterparty: "成都宏泰劳务有限公司",
        companyEntityName: null
      }))
    },
    contractVersion: {
      findUnique: jest.fn(async () => ({
        id: "cv-aff-1",
        contractId: "contract-aff-1",
        signingSubjectType: "affiliate",
        affiliateNameSnapshot: "中建三局施工企业",
        companyEntityNameSnapshot: null,
        amountCents: 2_000_000n,
        draftData: {}
      }))
    },
    settlement: { findMany: jest.fn(async () => []) },
    contractPartySnapshot: {
      findFirst: jest.fn(async () => ({
        businessPartyVersionId: "bpv-1",
        snapshot: {
          name: "成都宏泰劳务有限公司",
          bankName: "中国工商银行成都高新支行",
          bankAccountNo: "4402202609100008899"
        }
      }))
    }
  });
  const service = new ApprovalFormService(prisma as never, {} as never, { record: jest.fn() } as never);
  const resolvedCompany = await (service as unknown as {
    resolveCompanyName: (tx: unknown, bt: string, bid: string) => Promise<string>;
  }).resolveCompanyName(prisma, "payment_request", "pay-aff-1");
  expect(resolvedCompany).toBe("中建三局施工企业");

  const summary = await (service as unknown as {
    resolveBusinessSummary: (tx: unknown, bt: string, bid: string, ctx: { applicantName: string; companyName: string }) => Promise<Array<{ label: string; value: string }>>;
  }).resolveBusinessSummary(prisma, "payment_request", "pay-aff-1", {
    applicantName: "经办员王",
    companyName: resolvedCompany
  });
  expect(summary.find((r) => r.label === "付款主体")?.value).toBe("中建三局施工企业");
  expect(summary.find((r) => r.label === "收款方名称")?.value).toBe("成都宏泰劳务有限公司");
  expect(summary.find((r) => r.label === "开户银行")?.value).toBe("中国工商银行成都高新支行");
  expect(summary.find((r) => r.label === "银行账号")?.value).toBe("4402202609100008899");
  expect(summary.find((r) => r.label === "付款类型")?.value).toBe("表外合同直接付款");
  expect(summary.find((r) => r.label === "付款事由")?.value).toBe("表外主体施工进度款");
});

it("P0-10: 旧合同并联待审路径下表外合同对方单位取乙方而非甲方施工企业", async () => {
  const { version, instance, prisma, download } = pendingContractApprovalFixture();
  Object.assign(version, {
    numericProtocolVersion: 1,
    signingSubjectType: "affiliate",
    companyEntityNameSnapshot: null,
    companyEntityIdSnapshot: null,
    affiliateAssignmentId: "aff-assign-1",
    affiliateNameSnapshot: "中铁总包施工企业",
    amountLimitType: "capped",
    draftData: {
      contractName: "表外钢筋加工分包合同",
      partyValues: {
        party_a: "中铁总包施工企业",
        party_b: "川西钢筋劳务公司"
      }
    }
  });
  const marker = {
    mode: "any",
    protocolVersion: 1,
    executionMode: "parallel",
    legacyContractCutover: true,
    originatorUserIds: ["applicant-1"]
  };
  Object.assign(instance, {
    frozenNodes: [
      {
        ...marker,
        name: "项目经理",
        roleKeys: ["project_manager"],
        roleScopesByRole: { project_manager: "project" },
        candidateUserIdsByRole: { project_manager: ["manager-1"] },
        approvedRoleKeys: ["project_manager"]
      },
      {
        ...marker,
        name: "董事长/总经理",
        roleKeys: ["chairman", "general_manager"],
        roleScopesByRole: { chairman: "global", general_manager: "global" },
        candidateUserIdsByRole: { chairman: ["chairman-1"], general_manager: [] },
        approvedRoleKeys: []
      }
    ]
  });
  Object.assign(prisma.approvalInstance, { findMany: jest.fn().mockResolvedValue([{ id: instance.id }]) });
  Object.assign(prisma, {
    handwrittenSignatureVersion: {
      findUnique: jest.fn().mockResolvedValue({
        source: "canvas",
        userId: "manager-1",
        fileId: "signature-1",
        contentSha256: createHash("sha256").update(PNG_1X1).digest("hex")
      })
    }
  });

  const result = await download();
  const normalized = pdfPublicTextItems(result.buffer)
    .map((item) => item.text)
    .join("\n")
    .replace(/戶/gu, "户");
  const compact = normalized.replace(/\s+/gu, "");
  expect(compact).toContain("甲方中铁总包施工企业");
  expect(compact).toContain("乙方川西钢筋劳务公司");
  expect(compact).not.toContain("乙方中铁总包施工企业");
});

describe("Wave D: parallel purchase notification whitelist, pending spot payment & 5 extra doc types", () => {
  it("allows legacy spot_parallel_duty_notification_v1 purchase events (without nodeIndex) only when approved", async () => {
    const { finalApprovalEvidence } = await import("./approval-evidence");
    const parallelNodes = [
      { name: "物资主管", mode: "any", roleKeys: ["material_director"], approvedRoleKeys: ["material_director"], protocolVersion: 1, executionMode: "parallel" }
    ];
    const sigHash = createHash("sha256").update(PNG_1X1).digest("hex");
    const logs = [
      {
        id: "approve-1",
        action: "approve",
        actorUserId: "user-mat",
        approvedRoleKey: "material_director",
        signatureFileIdSnapshot: "sig-1",
        signatureVersionIdSnapshot: "sv-1",
        signatureSha256Snapshot: sigHash,
        metadata: { approverName: "张主管" }
      },
      {
        id: "legacy-purchase-notice",
        action: "system_notification",
        actorUserId: "user-app",
        metadata: {
          kind: "spot_parallel_duty_notification_v1",
          event: "queued",
          phase: "purchase",
          recipientId: "staff-1"
        }
      }
    ];
    const approved = finalApprovalEvidence("approved", parallelNodes, logs);
    expect(approved).toHaveLength(1);
    expect(() => finalApprovalEvidence("approval_pending", parallelNodes, logs)).toThrow("并联审批存在无法识别的签批或系统通知记录");
  });

  it("allows pending spot_procurement_payment downloadAvailability with incomplete flag", async () => {
    const instance = {
      id: "spot-pay-inst-1",
      businessType: "spot_procurement_payment",
      businessId: "spot-pay-1",
      status: "approval_pending",
      applicantUserId: "applicant-1",
      currentNodeIndex: 0,
      frozenNodes: [
        { name: "物资部主管", mode: "any", roleKeys: ["material_director"] },
        { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"] }
      ]
    };
    const prisma = buildPrisma({
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(instance) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) }
    });
    const spotAccess = { resolveBusinessDownloadAccess: jest.fn().mockResolvedValue("allowed") };
    const service = new ApprovalFormService(prisma as never, {} as never, undefined, undefined, spotAccess as never);
    await expect(service.downloadAvailability("spot_procurement_payment", "spot-pay-1", "chairman-1"))
      .resolves.toEqual({ available: true, incomplete: true });
    expect(spotAccess.resolveBusinessDownloadAccess).toHaveBeenCalledWith("spot_procurement_payment", "spot-pay-1", "chairman-1");
  });

  it.each([
    ["necessary_expense_reserve", { projectNecessaryExpenseReserveEntry: { findUnique: jest.fn().mockResolvedValue({ id: "ner-1", reserveId: "r-1", amountCents: 10000n, reason: "预留", status: "confirmed", preparedByUserId: "u-1" }) }, projectNecessaryExpenseReserve: { findUnique: jest.fn().mockResolvedValue({ id: "r-1", projectId: "p-1", businessCode: "NER-001", title: "测试预留", affiliateNameSnapshot: "某公司" }) } }],
    ["project_fund_dispute", { projectFundDisputeEntry: { findUnique: jest.fn().mockResolvedValue({ id: "pfd-1", disputeId: "d-1", amountCents: 20000n, status: "confirmed", preparedByUserId: "u-1" }) }, projectFundDispute: { findUnique: jest.fn().mockResolvedValue({ id: "d-1", projectId: "p-1", businessCode: "PFD-001", referenceCode: "REF-1", counterpartyNameSnapshot: "对方", affiliateNameSnapshot: "某公司" }) } }],
    ["fund_account_balance_registration", { fundAccountBalanceRegistration: { findUnique: jest.fn().mockResolvedValue({ id: "fab-1", version: 2, asOfDate: "2026-12-21", balanceYuan: "1000.0000", evidenceReference: "EV-1", reconciliationNote: "核对", reason: "更正", status: "confirmed", createdByUserId: "u-1" }) } }],
    ["registered_principal_return", { registeredPrincipalReturnApplication: { findUnique: jest.fn().mockResolvedValue({ id: "rpr-1", projectId: "p-1", contributorName: "出资人甲", requestedYuan: "5000.0000", approvedYuan: "5000.0000", reason: "归还", status: "approved", createdByUserId: "u-1" }) } }],
    ["actual_purchase_batch_correction", { actualPurchaseBatchCorrection: { findUnique: jest.fn().mockResolvedValue({ id: "apbc-1", batchId: "b-1", originalTotalAmountCents: 30000n, correctedTotalAmountCents: 25000n, reason: "更正总额", status: "confirmed", requestedByUserId: "u-1" }) }, actualPurchaseBatch: { findUnique: jest.fn().mockResolvedValue({ id: "b-1", projectId: "p-1", supplierName: "供应商甲" }) } }]
  ])("exposes %s in approval form downloadAvailability", async (businessType, modelOverrides) => {
    const sigHash = createHash("sha256").update(PNG_1X1).digest("hex");
    const instance = {
      id: `inst-${businessType}`,
      businessType,
      businessId: "biz-1",
      status: "approved",
      applicantUserId: "u-1",
      frozenNodes: [
        businessType === "actual_purchase_batch_correction"
          ? { name: "财务主管确认", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [], protocolVersion: 1 }
          : { name: "财务主管确认", mode: "any", roleKeys: ["finance_director"] }
      ]
    };
    const prisma = buildPrisma({
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(instance) },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([{
          id: "log-1",
          action: "approve",
          actorUserId: "u-fin",
          approvedRoleKey: "finance_director",
          signatureFileIdSnapshot: "sig-1",
          signatureVersionIdSnapshot: "sv-1",
          signatureSha256Snapshot: sigHash,
          metadata: { approverName: "王财务" }
        }])
      },
      ...modelOverrides
    });
    const files = { assertCanDownloadApprovalFormByBusiness: jest.fn().mockResolvedValue(undefined) };
    const service = new ApprovalFormService(prisma as never, files as never);
    await expect(service.downloadAvailability(businessType, "biz-1", "u-fin"))
      .resolves.toEqual({ available: true });
  });

  describe("pendingSerialApprovalEvidence (serial node-bucketed rollback)", () => {
    const validHash = createHash("sha256").update(PNG_1X1).digest("hex");
    const signed = (
      id: string,
      role: string,
      extraMetadata: Record<string, unknown> = {}
    ) => ({
      id,
      action: "approve",
      actorUserId: `user-${id}`,
      approvedRoleKey: role,
      signatureFileIdSnapshot: `file-${id}`,
      signatureVersionIdSnapshot: `ver-${id}`,
      signatureSha256Snapshot: validHash,
      metadata: { approverName: `审批人-${id}`, ...extraMetadata }
    });

    const nodes = [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "会签复核", mode: "all", roleKeys: ["contract_director", "finance_director"] },
      { name: "终审", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ];

    it("clears ALL signatures of a completed countersign (mode: all) node when reverted by return_to_previous or reject_previous", () => {
      const n0 = signed("n0", "project_manager");
      const n1a = signed("n1a", "contract_director");
      const n1b = signed("n1b", "finance_director");
      const n1aRetry = signed("n1a-retry", "contract_director");

      // Node 2 returns to Node 1 -> both n1a and n1b must be cleared, keeping only n0
      expect(
        pendingSerialApprovalEvidence(nodes, [
          n0,
          n1a,
          n1b,
          { id: "ret-1", action: "return_to_previous", metadata: { nodeIndex: 2, returnToNodeIndex: 1 } }
        ]).map((l) => l.id)
      ).toEqual(["n0"]);

      // Legacy reject_previous behaves identically and subsequent re-approval populates clean bucket
      expect(
        pendingSerialApprovalEvidence(nodes, [
          n0,
          n1a,
          n1b,
          { id: "ret-legacy", action: "reject_previous" },
          n1aRetry
        ]).map((l) => l.id)
      ).toEqual(["n0", "n1a-retry"]);
    });

    it("clears BOTH the partially signed countersign node K and the reverted preceding node K-1", () => {
      const n0 = signed("n0", "project_manager");
      const n1Partial = signed("n1-partial", "contract_director");

      // Node 1 is partially signed (cursor stays at 1); finance_director returns to Node 0
      expect(
        pendingSerialApprovalEvidence(nodes, [
          n0,
          n1Partial,
          { id: "ret-0", action: "return_to_previous", metadata: { nodeIndex: 1, returnToNodeIndex: 0 } }
        ])
      ).toEqual([]);
    });

    it("preserves node 0 signature when reverting an unsigned approval on node 1 and handles double rollback & node_skipped", () => {
      const n0 = signed("n0", "project_manager");
      const n1Unsigned = {
        id: "n1-unsigned",
        action: "approve",
        actorUserId: "u-fin",
        approvedRoleKey: "finance_director",
        signatureFileIdSnapshot: null,
        signatureVersionIdSnapshot: null,
        signatureSha256Snapshot: null,
        metadata: { approverName: "无签名审批" }
      };
      const anyNodes = [
        { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
        { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
        { name: "董事长", mode: "any", roleKeys: ["chairman"] }
      ];

      // Blind flat pop() would have dropped n0! Per-node bucket clears node 1 and preserves n0.
      expect(
        pendingSerialApprovalEvidence(anyNodes, [
          n0,
          n1Unsigned,
          { id: "ret-1", action: "return_to_previous" }
        ]).map((l) => l.id)
      ).toEqual(["n0"]);

      // Double rollback (node 2 -> node 1 -> node 0) clears everything cleanly
      const n1 = signed("n1", "finance_director");
      expect(
        pendingSerialApprovalEvidence(anyNodes, [
          n0,
          n1,
          { id: "ret-a", action: "return_to_previous" },
          { id: "ret-b", action: "return_to_previous" }
        ])
      ).toEqual([]);

      // node_skipped advances cursor without leaving ghost entries, and targetNodeIndex rewinds across skipped nodes cleanly
      const n2 = signed("n2", "chairman");
      expect(
        pendingSerialApprovalEvidence(anyNodes, [
          n0,
          { id: "skip-1", action: "node_skipped" },
          n2
        ]).map((l) => l.id)
      ).toEqual(["n0", "n2"]);
      expect(
        pendingSerialApprovalEvidence(anyNodes, [
          n0,
          { id: "skip-1", action: "node_skipped" },
          { id: "ret-target-0", action: "return_to_previous", metadata: { targetNodeIndex: 0 } }
        ])
      ).toEqual([]);
    });
  });

  describe("P1-7 voided approved unpaid temporary_contract_advance PDF & archive hardening", () => {
    async function makePdfBufferWithKeywords(keywords: string): Promise<Buffer> {
      const doc = await PDFDocument.create();
      doc.addPage([200, 200]);
      doc.setKeywords([keywords]);
      return Buffer.from(await doc.save());
    }

    it("excludes abandoned temporary_contract_advance from listForDownload while retaining active approved_pending_payment advances", async () => {
      const validSig = Buffer.from("fake-sig");
      const validSha = createHash("sha256").update(validSig).digest("hex");
      const now = new Date("2026-12-28T08:00:00.000Z");
      const mkInstance = (id: string, businessId: string) => ({
        id,
        businessType: "temporary_contract_advance",
        businessId,
        flowType: "temporary_contract_advance.approve",
        status: "approved",
        applicantUserId: "u-app",
        frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"], approvedRoleKeys: ["chairman"] }],
        createdAt: now,
        updatedAt: now
      });
      const instVoided = mkInstance("inst-voided", "adv-voided");
      const instActive = mkInstance("inst-active", "adv-active");

      const prisma = {
        user: {
          findUnique: jest.fn(async () => ({ id: "u-fin", name: "财务", isActive: true })),
          findMany: jest.fn(async () => [{ id: "u-app", name: "经办人" }])
        },
        approvalInstance: {
          findMany: jest.fn(async () => [instVoided, instActive]),
          findFirst: jest.fn(async ({ where }: { where: { businessId: string } }) =>
            where.businessId === "adv-voided" ? instVoided : instActive
          )
        },
        approvalActionLog: {
          findMany: jest.fn(async () => [
            {
              id: "log-1",
              approvalInstanceId: "inst-voided",
              actorUserId: "u-chair",
              action: "approve",
              approvedRoleKey: "chairman",
              signatureFileIdSnapshot: "sig-1",
              signatureVersionIdSnapshot: "sv-1",
              signatureSha256Snapshot: validSha,
              metadata: { approverName: "赵董" },
              createdAt: now
            },
            {
              id: "log-2",
              approvalInstanceId: "inst-active",
              actorUserId: "u-chair",
              action: "approve",
              approvedRoleKey: "chairman",
              signatureFileIdSnapshot: "sig-1",
              signatureVersionIdSnapshot: "sv-1",
              signatureSha256Snapshot: validSha,
              metadata: { approverName: "赵董" },
              createdAt: now
            }
          ])
        },
        temporaryContractAdvance: {
          findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) => ({
            id: where.id,
            code: where.id === "adv-voided" ? "ZFK-VOID" : "ZFK-ACTIVE",
            status: where.id === "adv-voided" ? "abandoned" : "approved_pending_payment",
            projectId: "proj-1",
            applicantUserId: "u-app",
            payerCompanyNameSnapshot: "建工公司",
            payeeNameSnapshot: "收款方",
            payeeBankName: "中行",
            payeeBankAccount: "6222",
            expectedContractSummary: "主体钢筋",
            urgencyReason: "急付",
            expectedSignDate: now,
            requestedAmountCents: 100_000n,
            approvedAmountCents: 100_000n
          }))
        },
        project: {
          findUniqueOrThrow: jest.fn(async () => ({ id: "proj-1", name: "示范项目" })),
          findUnique: jest.fn(async () => ({ id: "proj-1", name: "示范项目" }))
        }
      };
      const files = {
        assertCanDownloadApprovalFormByBusiness: jest.fn(async () => undefined)
      };

      const client = Object.assign(prisma, {
        $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(prisma))
      });
      const service = new ApprovalFormService(client as never, files as never);
      const list = await service.listForDownload("u-fin");
      expect(list.items.map((item) => item.businessId)).toEqual(["adv-active"]);
    });

    it("invalidates stale pre-void cached PDF on renderForDownload & tryRefreshLatestForBusiness when temporary_contract_advance becomes abandoned, and detects concurrent void via freeze token", async () => {
      const preVoidBuffer = await makePdfBufferWithKeywords("建工智管审批单V6");
      const freshRenderedBuffer = await makePdfBufferWithKeywords("raw-render");
      const sigSha = createHash("sha256").update(PNG_1X1).digest("hex");
      const now = new Date("2026-12-28T09:00:00.000Z");
      const instance = {
        id: "inst-adv-1",
        businessType: "temporary_contract_advance",
        businessId: "adv-1",
        flowType: "temporary_contract_advance.approve",
        status: "approved",
        applicantUserId: "u-app",
        frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"], approvedRoleKeys: ["chairman"] }],
        createdAt: now,
        updatedAt: now
      };
      let advanceStatus = "abandoned";
      let advanceUpdatedAt = new Date("2026-12-28T10:00:00.000Z");
      const pdfDoc = {
        id: "pdf-1",
        businessType: "temporary_contract_advance",
        businessId: "adv-1",
        fileId: "file-prevoid",
        templateKey: "approval_form",
        approvalInstanceId: "inst-adv-1",
        createdAt: now
      };
      const uploadedFiles = new Map<string, Buffer>([
        ["file-prevoid", preVoidBuffer],
        ["sig-file-1", PNG_1X1]
      ]);
      let uploadSeq = 0;

      const prisma = {
        approvalInstance: {
          findFirst: jest.fn(async () => instance),
          findUnique: jest.fn(async () => instance)
        },
        approvalActionLog: {
          findFirst: jest.fn(async () => ({ id: "log-1" })),
          findMany: jest.fn(async () => [
            {
              id: "log-1",
              approvalInstanceId: "inst-adv-1",
              actorUserId: "u-chair",
              action: "approve",
              approvedRoleKey: "chairman",
              signatureFileIdSnapshot: "sig-file-1",
              signatureVersionIdSnapshot: "sig-ver-1",
              signatureSha256Snapshot: sigSha,
              metadata: { approverName: "赵董" },
              createdAt: now
            }
          ])
        },
        pdfDocument: {
          findFirst: jest.fn(async () => pdfDoc),
          updateMany: jest.fn(async ({ data }: { data: { fileId: string } }) => {
            pdfDoc.fileId = data.fileId;
            return { count: 1 };
          })
        },
        approvalFormGenerationClaim: {
          findUnique: jest.fn(async () => null),
          updateMany: jest.fn(async () => ({ count: 1 }))
        },
        temporaryContractAdvance: {
          findUnique: jest.fn(async () => ({
            id: "adv-1",
            status: advanceStatus,
            updatedAt: advanceUpdatedAt
          })),
          findUniqueOrThrow: jest.fn(async () => ({
            id: "adv-1",
            code: "ZFK-2026-990",
            status: advanceStatus,
            projectId: "proj-1",
            applicantUserId: "u-app",
            payerCompanyNameSnapshot: "建工公司",
            payeeNameSnapshot: "收款方",
            payeeBankName: "中行",
            payeeBankAccount: "6222",
            expectedContractSummary: "主体钢筋",
            urgencyReason: "急付",
            expectedSignDate: now,
            requestedAmountCents: 100_000n,
            approvedAmountCents: 100_000n,
            updatedAt: advanceUpdatedAt
          }))
        },
        user: {
          findUnique: jest.fn(async () => ({ id: "u-fin", name: "财务", phone: "13800001111" })),
          findMany: jest.fn(async () => [{ id: "u-app", name: "经办人" }, { id: "u-chair", name: "赵董" }])
        },
        project: {
          findUniqueOrThrow: jest.fn(async () => ({ id: "proj-1", name: "示范项目" }))
        },
        auditLog: {
          create: jest.fn(async () => ({ id: "audit-1" }))
        }
      };
      const files = {
        assertCanDownloadApprovalFormByBusiness: jest.fn(async () => undefined),
        assertApprovalFormArchiveAnchor: jest.fn(async () => undefined),
        getFileBuffer: jest.fn(async (fileId: string) => ({
          buffer: uploadedFiles.get(fileId)!,
          file: { originalName: "审批单-ZFK-2026-990.pdf" }
        })),
        uploadPrivateFile: jest.fn(async ({ buffer }: { buffer: Buffer }) => {
          const id = `file-refreshed-${++uploadSeq}`;
          uploadedFiles.set(id, buffer);
          return { id };
        }),
        discardUnlinkedGeneratedFile: jest.fn(async () => undefined)
      };

      const client = Object.assign(prisma, {
        $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(prisma))
      });
      const service = new ApprovalFormService(client as never, files as never);
      const renderPdfSpy = jest
        .spyOn(service as unknown as { renderPdf: (input: unknown) => Promise<Buffer> }, "renderPdf")
        .mockResolvedValue(freshRenderedBuffer);

      // 1. renderForDownload invalidates stale pre-void PDF, re-renders with voided title & summary, marks voided keyword, and persists refresh
      const downloaded = await service.renderForDownload(
        "temporary_contract_advance",
        "adv-1",
        "u-fin",
        undefined,
        "核查作废审批单",
        undefined,
        "inline"
      );
      expect(renderPdfSpy).toHaveBeenCalledTimes(1);
      expect(renderPdfSpy.mock.calls[0]?.[0]).toMatchObject({
        title: "待补合同暂付款审批单（已作废）",
        summary: expect.arrayContaining([
          { label: "暂付款状态", value: "已作废（已批未付作废）" }
        ])
      });
      const parsedDownloaded = await PDFDocument.load(downloaded.buffer);
      expect(parsedDownloaded.getKeywords()).toContain("建工智管审批单V6-已作废");
      expect(pdfDoc.fileId).toBe("file-refreshed-1");

      // 2. Subsequent renderForDownload hits the refreshed voided cache without re-rendering
      await service.renderForDownload(
        "temporary_contract_advance",
        "adv-1",
        "u-fin",
        undefined,
        "复查作废审批单",
        undefined,
        "inline"
      );
      expect(renderPdfSpy).toHaveBeenCalledTimes(1);

      // 3. tryRefreshLatestForBusiness supports temporary_contract_advance post-commit refresh cleanly
      await service.tryRefreshLatestForBusiness(
        "temporary_contract_advance",
        "adv-1",
        "u-fin",
        "temporary_contract_advance.void_approved"
      );
      expect(renderPdfSpy).toHaveBeenCalledTimes(2);
      expect(pdfDoc.fileId).toBe("file-refreshed-2");

      // 4. Freeze token detects concurrent void transition during download
      advanceStatus = "approved_pending_payment";
      advanceUpdatedAt = new Date("2026-12-28T09:30:00.000Z");
      pdfDoc.fileId = "file-prevoid";
      let calls = 0;
      prisma.temporaryContractAdvance.findUnique.mockImplementation(async () => {
        calls += 1;
        return calls <= 2
          ? { id: "adv-1", status: "approved_pending_payment", updatedAt: new Date("2026-12-28T09:30:00.000Z") }
          : { id: "adv-1", status: "abandoned", updatedAt: new Date("2026-12-28T10:05:00.000Z") };
      });
      await expect(
        service.renderForDownload(
          "temporary_contract_advance",
          "adv-1",
          "u-fin",
          undefined,
          "并发作废检测",
          undefined,
          "inline"
        )
      ).rejects.toThrow("审批状态或签名记录已变化");
    });

    it("hides downloadAvailability for voided temporary_contract_advance, enforces void watermark in readRetainedForm/mergeRetainedForms, and records non-void marker when not voided", async () => {
      const basePdf = await makePdfBufferWithKeywords("建工智管审批单V6");
      const sigSha = createHash("sha256").update(PNG_1X1).digest("hex");
      const now = new Date("2026-12-28T09:00:00.000Z");
      const instance = {
        id: "inst-adv-2",
        businessType: "temporary_contract_advance",
        businessId: "adv-2",
        flowType: "temporary_contract_advance.approve",
        status: "approved",
        applicantUserId: "u-app",
        frozenNodes: [{ name: "董事长", mode: "any", roleKeys: ["chairman"], approvedRoleKeys: ["chairman"] }],
        createdAt: now,
        updatedAt: now
      };
      let advanceStatus: "abandoned" | "approved_pending_payment" = "abandoned";
      const pdfDoc = {
        id: "pdf-2",
        businessType: "temporary_contract_advance",
        businessId: "adv-2",
        fileId: "file-init",
        templateKey: "approval_form",
        approvalInstanceId: "inst-adv-2",
        createdAt: now
      };
      const auditRecords: Array<Record<string, unknown>> = [];
      const prisma = {
        approvalInstance: {
          findFirst: jest.fn(async () => instance),
          findUnique: jest.fn(async () => instance)
        },
        approvalActionLog: {
          findFirst: jest.fn(async () => ({ id: "log-1" })),
          findMany: jest.fn(async () => [
            {
              id: "log-1",
              approvalInstanceId: "inst-adv-2",
              actorUserId: "u-chair",
              action: "approve",
              approvedRoleKey: "chairman",
              signatureFileIdSnapshot: "sig-file-1",
              signatureVersionIdSnapshot: "sig-ver-1",
              signatureSha256Snapshot: sigSha,
              metadata: { approverName: "赵董" },
              createdAt: now
            }
          ])
        },
        pdfDocument: {
          findFirst: jest.fn(async () => pdfDoc),
          updateMany: jest.fn(async ({ data }: { data: { fileId: string } }) => {
            pdfDoc.fileId = data.fileId;
            return { count: 1 };
          })
        },
        approvalFormGenerationClaim: {
          findUnique: jest.fn(async () => null),
          updateMany: jest.fn(async () => ({ count: 1 }))
        },
        temporaryContractAdvance: {
          findUnique: jest.fn(async () => ({
            id: "adv-2",
            status: advanceStatus,
            updatedAt: now
          })),
          findUniqueOrThrow: jest.fn(async () => ({
            id: "adv-2",
            code: "ZFK-2026-991",
            status: advanceStatus,
            projectId: "proj-1",
            applicantUserId: "u-app",
            payerCompanyNameSnapshot: "建工公司",
            payeeNameSnapshot: "收款方",
            payeeBankName: "中行",
            payeeBankAccount: "6222",
            expectedContractSummary: "主体钢筋",
            urgencyReason: "急付",
            expectedSignDate: now,
            requestedAmountCents: 100_000n,
            approvedAmountCents: 100_000n,
            updatedAt: now
          }))
        },
        user: {
          findUnique: jest.fn(async () => ({ id: "u-fin", isActive: true, name: "财务", phone: "13800001111" })),
          findMany: jest.fn(async () => [{ id: "u-app", name: "经办人" }, { id: "u-chair", name: "赵董" }])
        },
        project: {
          findUniqueOrThrow: jest.fn(async () => ({ id: "proj-1", name: "示范项目" }))
        }
      };
      const files = {
        assertCanDownloadApprovalFormByBusiness: jest.fn(async () => undefined),
        assertApprovalFormArchiveAnchor: jest.fn(async () => undefined),
        getFileBuffer: jest.fn(async (fileId: string) => ({
          buffer: fileId === "sig-file-1" ? PNG_1X1 : basePdf,
          file: { originalName: "审批单-ZFK-2026-991.pdf" }
        })),
        uploadPrivateFile: jest.fn(async () => ({ id: `file-up-${auditRecords.length + 1}` })),
        discardUnlinkedGeneratedFile: jest.fn(async () => undefined)
      };
      const audit = {
        record: jest.fn(async (_tx: unknown, payload: Record<string, unknown>) => {
          auditRecords.push(payload);
        })
      };
      const client = Object.assign(prisma, {
        $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(prisma))
      });
      const service = new ApprovalFormService(client as never, files as never, audit as never);
      jest
        .spyOn(service as unknown as { renderPdf: (input: unknown) => Promise<Buffer> }, "renderPdf")
        .mockResolvedValue(basePdf);

      // 1. downloadAvailability returns { available: false } when abandoned, and { available: true } when approved_pending_payment
      await expect(
        service.downloadAvailability("temporary_contract_advance", "adv-2", "u-fin")
      ).resolves.toEqual({ available: false });
      await expect(
        service.readRetainedForm("temporary_contract_advance", "adv-2", "u-fin", "attachment", "inst-adv-2")
      ).rejects.toThrow("当前审批单不可查看");
      await expect(
        service.mergeRetainedForms(
          [{ businessType: "temporary_contract_advance", businessId: "adv-2", expectedApprovalInstanceId: "inst-adv-2" }],
          "u-fin"
        )
      ).rejects.toThrow("当前审批单不可查看");

      // 2. Defense-in-depth: even if downloadAvailability is bypassed, readRetainedForm & mergeRetainedForms stamp the voided watermark
      const watermarkSpy = jest.spyOn(approvalPdfWatermark, "watermarkApprovalPdf").mockResolvedValue(basePdf);
      const availSpy = jest.spyOn(service, "downloadAvailability").mockResolvedValue({ available: true });
      await service.readRetainedForm("temporary_contract_advance", "adv-2", "u-fin", "attachment", "inst-adv-2");
      expect(watermarkSpy).toHaveBeenCalledWith(
        expect.any(Buffer),
        expect.arrayContaining(["已作废 · 严禁作为付款依据"])
      );
      watermarkSpy.mockClear();
      await service.mergeRetainedForms(
        [{ businessType: "temporary_contract_advance", businessId: "adv-2", expectedApprovalInstanceId: "inst-adv-2" }],
        "u-fin"
      );
      expect(watermarkSpy).toHaveBeenCalledWith(
        expect.any(Buffer),
        ["已作废 · 严禁作为付款依据"]
      );
      availSpy.mockRestore();
      watermarkSpy.mockRestore();

      // 3. refreshLatestForBusiness logs VOIDED marker when abandoned, and formal V6 marker when NOT abandoned
      auditRecords.length = 0;
      advanceStatus = "abandoned";
      await service.refreshLatestForBusiness("temporary_contract_advance", "adv-2", "u-fin");
      expect(auditRecords.at(-1)?.metadata).toMatchObject({ marker: "建工智管审批单V6-已作废" });

      advanceStatus = "approved_pending_payment";
      await expect(
        service.downloadAvailability("temporary_contract_advance", "adv-2", "u-fin")
      ).resolves.toEqual({ available: true });
      await service.refreshLatestForBusiness("temporary_contract_advance", "adv-2", "u-fin");
      expect(auditRecords.at(-1)?.metadata).toMatchObject({ marker: "建工智管审批单V6" });
    });
  });
});
