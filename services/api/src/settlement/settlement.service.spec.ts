import { attachApprovalSignatureFixture } from "../approval/approval-evidence-test-fixture";
// 该套件验证原审批/归档职责；履约范围事务守卫由 contract-economic-* 与 PostgreSQL 套件独立覆盖。
jest.mock("../contract-ledger/contract-economic-coverage", () => ({ ...jest.requireActual("../contract-ledger/contract-economic-coverage"), lockEconomicProject: jest.fn().mockResolvedValue(undefined), assertEconomicContractReady: jest.fn().mockResolvedValue(undefined) }));
import * as ExcelJS from "exceljs";
import { Prisma } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/library";
import {
  calculateFinalSettlementCurrentAmountBigInt,
  calculateSettlementLineTotalBigInt,
  calculateSettlementPayableAmountBigInt,
  SettlementService
} from "./settlement.service";

describe("settlement bigint calculations", () => {
  it("keeps settlement line totals and payable ratios in bigint", () => {
    expect(calculateSettlementLineTotalBigInt([9_007_199_254_740_993n, 7n])).toBe(
      9_007_199_254_741_000n
    );
    expect(calculateSettlementPayableAmountBigInt(9_007_199_254_740_993n, 8_000)).toBe(
      7_205_759_403_792_794n
    );
  });

  it("subtracts previous effective settlements from a bigint final total", () => {
    expect(
      calculateFinalSettlementCurrentAmountBigInt(9_007_199_254_740_993n, [
        9_007_199_254_700_000n,
        993n
      ])
    ).toBe(40_000n);
  });
});

describe("SettlementService", () => {
  const settlementCapacityLineage = [{
    id: "contract-version-1",
    baseVersionId: null,
    changeType: "original",
    changeDirection: null,
    changeAmountCents: null,
    cumulativeIncreaseCents: 0n,
    amountCents: 9_223_372_036_854_775_807n,
    pricingNature: "fixed_total",
    amountLimitType: "capped",
    status: "effective",
    effectiveAt: new Date("2026-01-01T00:00:00.000Z")
  }];
  const service = new SettlementService();
  const audit = {
    record: jest.fn()
  };
  const auth = {
    confirmPassword: jest.fn()
  };

  beforeEach(() => {
    audit.record.mockReset();
    auth.confirmPassword.mockReset();
    auth.confirmPassword.mockResolvedValue({ ok: true });
  });

  it("uploads a signed settlement archive file and waits for director confirmation", async () => {
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          status: "approved_pending_archive"
        }),
        update: jest.fn().mockResolvedValue({
          id: "settlement-1",
          status: "pending_archive_confirm"
        })
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1"
        })
      },
      settlementArchiveFile: {
        create: jest.fn().mockResolvedValue({
          id: "settlement-archive-file-1",
          status: "pending_confirm"
        })
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const files = {
      assertCanDownloadFile: jest.fn().mockResolvedValue({ id: "file-1" })
    };
    const settlementService = new SettlementService(
      prisma as never,
      audit as never,
      undefined,
      files as never
    );

    const result = await settlementService.uploadArchiveFile("settlement-1", "user-contract-staff", {
      fileId: "file-1"
    });

    expect(result.status).toBe("pending_confirm");
    expect(files.assertCanDownloadFile).toHaveBeenCalledWith(tx, "file-1", "user-contract-staff");
    expect(tx.settlementArchiveFile.create).toHaveBeenCalledWith({
      data: {
        settlementId: "settlement-1",
        fileId: "file-1",
        uploadedByUserId: "user-contract-staff",
        status: "pending_confirm"
      }
    });
    expect(tx.settlement.update).toHaveBeenCalledWith({
      where: { id: "settlement-1" },
      data: { status: "pending_archive_confirm" }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "user-contract-staff",
      action: "settlement.archive.upload",
      businessType: "settlement",
      businessId: "settlement-1",
      metadata: {
        fileId: "file-1",
        archiveFileId: "settlement-archive-file-1"
      }
    });
  });

  it("结算单不存在时不能上传归档文件", async () => {
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn()
      },
      settlementArchiveFile: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const files = {
      assertCanDownloadFile: jest.fn()
    };
    const settlementService = new SettlementService(
      prisma as never,
      audit as never,
      undefined,
      files as never
    );

    await expect(
      settlementService.uploadArchiveFile("settlement-missing", "user-contract-staff", {
        fileId: "file-1"
      })
    ).rejects.toThrow("未找到结算单，请刷新结算台账后重试");
    expect(files.assertCanDownloadFile).not.toHaveBeenCalled();
    expect(tx.settlementArchiveFile.create).not.toHaveBeenCalled();
  });

  it("结算单尚未通过审批时不能上传归档文件", async () => {
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          status: "approval_pending"
        }),
        update: jest.fn()
      },
      settlementArchiveFile: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const files = {
      assertCanDownloadFile: jest.fn()
    };
    const settlementService = new SettlementService(
      prisma as never,
      audit as never,
      undefined,
      files as never
    );

    await expect(
      settlementService.uploadArchiveFile("settlement-1", "user-contract-staff", {
        fileId: "file-1"
      })
    ).rejects.toThrow("当前结算单尚不能上传归档文件，请确认审批已通过并等待归档");
    expect(files.assertCanDownloadFile).not.toHaveBeenCalled();
    expect(tx.settlementArchiveFile.create).not.toHaveBeenCalled();
  });

  it("结算归档上传服务不可用时给出中文业务提示", async () => {
    const settlementService = new SettlementService(undefined as never, audit as never);

    await expect(
      settlementService.uploadArchiveFile("settlement-1", "user-contract-staff", {
        fileId: "file-1"
      })
    ).rejects.toThrow("结算归档上传服务暂不可用，请稍后重试或联系管理员");
  });

  it("结算归档文件服务不可用时不能上传归档文件", async () => {
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          status: "approved_pending_archive"
        }),
        update: jest.fn()
      },
      settlementArchiveFile: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const settlementService = new SettlementService(prisma as never, audit as never);

    await expect(
      settlementService.uploadArchiveFile("settlement-1", "user-contract-staff", {
        fileId: "file-1"
      })
    ).rejects.toThrow("结算归档文件服务暂不可用，请稍后重试或联系管理员");
    expect(tx.settlementArchiveFile.create).not.toHaveBeenCalled();
    expect(tx.settlement.update).not.toHaveBeenCalled();
  });

  it("does not expose internal user account in settlement approval PDF rows", async () => {
    const tx = {
      user: {
        findMany: jest.fn().mockResolvedValue([])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "budget_director" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const settlementService = new SettlementService();
    const result = (
      settlementService as unknown as {
        buildSettlementApprovalRows(
          tx: unknown,
          projectId: string,
          frozenNodes: Array<{ name: string; roleKeys: string[]; mode: string }>,
          actionLogs: Array<{
            action: string;
            actorUserId: string;
            comment: string | null;
            createdAt: Date;
            metadata: unknown;
          }>
        ): Promise<Array<{ approverName: string }>>;
      }
    ).buildSettlementApprovalRows(
      tx,
      "project-1",
      [{ name: "预算部主管", roleKeys: ["budget_director"], mode: "any" }],
      [
        {
          action: "approve",
          actorUserId: "budget-director-internal-id",
          comment: "同意",
          createdAt: new Date("2026-07-03T10:00:00.000Z"),
          metadata: {}
        }
      ]
    );

    await expect(result).rejects.toThrow("审批记录与冻结节点不一致");
  });

  it("confirms a signed negative settlement archive and creates its recovery balance", async () => {
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          status: "pending_archive_confirm",
          projectId: "project-1",
          contractId: "contract-1",
          amountCents: -10_000n,
          processId: "process-1"
        }),
        update: jest.fn().mockResolvedValue({
          id: "settlement-1",
          status: "effective",
          projectId: "project-1",
          contractId: "contract-1",
          amountCents: -10_000n,
          processId: "process-1"
        })
      },
      settlementArchiveFile: {
        findFirst: jest.fn().mockResolvedValue({
          id: "settlement-archive-file-1",
          status: "pending_confirm"
        }),
        update: jest.fn().mockResolvedValue({
          id: "settlement-archive-file-1",
          status: "confirmed"
        })
      },
      projectSettlementExceptionQuotaUsage: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const operatingSources = {
      appendConfirmedSourceIfEnabledInTransaction: jest.fn()
    };
    const settlementService = new SettlementService(
      prisma as never,
      audit as never,
      auth as never,
      undefined,
      undefined,
      undefined,
      operatingSources as never
    );

    const result = await settlementService.confirmArchiveFile(
      "settlement-1",
      "user-contract-director",
      {
        archiveFileId: "settlement-archive-file-1",
        confirmationPassword: "current-password"
      }
    );

    expect(result.status).toBe("effective");
    expect(
      operatingSources.appendConfirmedSourceIfEnabledInTransaction
    ).toHaveBeenCalledWith(
      tx,
      {
        projectId: "project-1",
        sourceType: "settlement",
        sourceBusinessId: "settlement-1"
      },
      "user-contract-director"
    );
    expect(auth.confirmPassword).toHaveBeenCalledWith(
      "user-contract-director",
      "current-password"
    );
    expect(tx.settlementArchiveFile.update).toHaveBeenCalledWith({
      where: { id: "settlement-archive-file-1" },
      data: {
        confirmedByUserId: "user-contract-director",
        confirmedAt: expect.any(Date),
        status: "confirmed"
      }
    });
    expect(tx.settlement.update).toHaveBeenCalledWith({
      where: { id: "settlement-1" },
      data: { status: "effective" }
    });
    expect(tx.projectSettlementExceptionQuotaUsage.updateMany).toHaveBeenCalledWith({
      where: { settlementId: "settlement-1", status: "occupied" },
      data: { status: "used" }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "user-contract-director",
      action: "settlement.exception_quota.use",
      businessType: "settlement",
      businessId: "settlement-1",
      metadata: { usedUsageCount: 1 }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "user-contract-director",
      action: "settlement.archive.confirm",
      businessType: "settlement",
      businessId: "settlement-1",
      metadata: {
        archiveFileId: "settlement-archive-file-1"
      }
    });
  });

  it("closes the contract atomically when a final settlement archive becomes effective", async () => {
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-final-1",
          contractId: "contract-1",
          isFinal: true,
          status: "pending_archive_confirm",
          amountCents: 0n
        }),
        update: jest.fn().mockResolvedValue({
          id: "settlement-final-1",
          contractId: "contract-1",
          isFinal: true,
          status: "effective",
          amountCents: 0n
        })
      },
      settlementArchiveFile: {
        findFirst: jest.fn().mockResolvedValue({ id: "archive-1", status: "pending_confirm" }),
        update: jest.fn().mockResolvedValue({ id: "archive-1", status: "confirmed" })
      },
      contract: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      projectSettlementExceptionQuotaUsage: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) }
    };
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const settlementService = new SettlementService(prisma as never, audit as never, auth as never);

    await settlementService.confirmArchiveFile("settlement-final-1", "user-contract-director", {
      archiveFileId: "archive-1",
      confirmationPassword: "current-password"
    });

    expect(tx.contract.updateMany).toHaveBeenCalledWith({
      where: { id: "contract-1", settlementClosedAt: null, finalSettlementId: null },
      data: { settlementClosedAt: expect.any(Date), finalSettlementId: "settlement-final-1" }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
      action: "contract.settlement.close",
      businessId: "contract-1"
    }));
  });

  it("rejects settlement archive confirmation without a confirmation password", async () => {
    const prisma = {
      $transaction: jest.fn()
    };
    const settlementService = new SettlementService(prisma as never, audit as never, auth as never);

    await expect(
      settlementService.confirmArchiveFile("settlement-1", "user-contract-director", {
        archiveFileId: "settlement-archive-file-1",
        confirmationPassword: ""
      })
    ).rejects.toThrow("确认结算归档需要当前登录密码");
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(auth.confirmPassword).not.toHaveBeenCalled();
  });

  it("结算归档确认服务不可用时给出中文业务提示", async () => {
    const settlementService = new SettlementService(undefined as never, audit as never, auth as never);

    await expect(
      settlementService.confirmArchiveFile("settlement-1", "user-contract-director", {
        archiveFileId: "settlement-archive-file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("结算归档确认服务暂不可用，请稍后重试或联系管理员");
    expect(auth.confirmPassword).not.toHaveBeenCalled();
  });

  it("结算归档确认密码服务不可用时给出中文业务提示", async () => {
    const prisma = {
      $transaction: jest.fn()
    };
    const settlementService = new SettlementService(prisma as never, audit as never);

    await expect(
      settlementService.confirmArchiveFile("settlement-1", "user-contract-director", {
        archiveFileId: "settlement-archive-file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("当前密码校验服务暂不可用，请稍后重试或联系管理员");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("结算单不存在时不能确认归档", async () => {
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn()
      },
      settlementArchiveFile: {
        findFirst: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const settlementService = new SettlementService(prisma as never, audit as never, auth as never);

    await expect(
      settlementService.confirmArchiveFile("settlement-missing", "user-contract-director", {
        archiveFileId: "settlement-archive-file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("未找到结算单，请刷新结算台账后重试");
    expect(tx.settlementArchiveFile.findFirst).not.toHaveBeenCalled();
    expect(tx.settlement.update).not.toHaveBeenCalled();
  });

  it("结算单尚未上传归档文件时不能确认归档", async () => {
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          status: "approved_pending_archive"
        }),
        update: jest.fn()
      },
      settlementArchiveFile: {
        findFirst: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const settlementService = new SettlementService(prisma as never, audit as never, auth as never);

    await expect(
      settlementService.confirmArchiveFile("settlement-1", "user-contract-director", {
        archiveFileId: "settlement-archive-file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("当前结算单尚不能确认归档，请先上传已签署的结算归档文件");
    expect(tx.settlementArchiveFile.findFirst).not.toHaveBeenCalled();
    expect(tx.settlement.update).not.toHaveBeenCalled();
  });

  it("待确认结算归档文件不存在时不能确认归档", async () => {
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          status: "pending_archive_confirm"
        }),
        update: jest.fn()
      },
      settlementArchiveFile: {
        findFirst: jest.fn().mockResolvedValue(null),
        update: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const settlementService = new SettlementService(prisma as never, audit as never, auth as never);

    await expect(
      settlementService.confirmArchiveFile("settlement-1", "user-contract-director", {
        archiveFileId: "settlement-archive-file-missing",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("未找到待确认的结算归档文件，请刷新后重试");
    expect(tx.settlementArchiveFile.update).not.toHaveBeenCalled();
    expect(tx.settlement.update).not.toHaveBeenCalled();
  });

  it("已处理的结算归档文件不能重复确认", async () => {
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          status: "pending_archive_confirm"
        }),
        update: jest.fn()
      },
      settlementArchiveFile: {
        findFirst: jest.fn().mockResolvedValue({
          id: "settlement-archive-file-1",
          status: "confirmed"
        }),
        update: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const settlementService = new SettlementService(prisma as never, audit as never, auth as never);

    await expect(
      settlementService.confirmArchiveFile("settlement-1", "user-contract-director", {
        archiveFileId: "settlement-archive-file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("该结算归档文件已处理，不能重复确认");
    expect(tx.settlementArchiveFile.update).not.toHaveBeenCalled();
    expect(tx.settlement.update).not.toHaveBeenCalled();
  });

  it("exports a draft settlement Excel sheet with the settlement template layout", async () => {
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          projectId: "project-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-1",
          code: "JS-2026-019",
          periodLabel: "2026-06",
          status: "approval_pending",
          amountCents: 1_000_000n,
          payableAmountCents: 800_000n,
          paidAmountCents: 0n,
          isFinal: false,
          invoiceTypeSnapshot: "vat_special",
          taxFactRevisionSnapshot: 3,
          createdAt: new Date("2026-07-01T00:00:00.000Z")
        }),
        findMany: jest.fn().mockResolvedValue([
          { amountCents: 300_000n }
        ])
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          code: "HT-2026-009",
          name: "幕墙分包合同",
          counterparty: "上海示例劳务有限公司",
          companyEntityName: "建工智管工程有限公司"
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          name: "总部综合楼"
        })
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue(settlementCapacityLineage),
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          invoiceType: "vat_general",
          taxMode: "single_rate",
          defaultTaxRatePercent: new Decimal("9"),
          taxFactRevision: 4
        })
      },
      contractTaxFactRevision: {
        findFirst: jest.fn().mockResolvedValue({
          revisionNo: 3,
          invoiceType: "vat_special",
          taxMode: "single_rate",
          defaultTaxRatePercent: new Decimal("13")
        })
      },
      settlementLine: {
        findMany: jest.fn().mockResolvedValue([
          {
            sourceType: "contract_bill_row",
            name: "钢筋材料",
            unit: "吨",
            quantity: new Decimal("1.23"),
            unitPriceCents: null,
            unitPriceSnapshot: new Decimal("4.56"),
            taxRatePercentSnapshot: new Decimal("13"),
            pricingModeSnapshot: "tax_inclusive",
            amountCents: 561n,
            taxExclusiveAmountCents: 496n,
            taxAmountCents: 65n,
            remark: "本期完成"
          }
        ])
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(null)
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const settlementService = new SettlementService(prisma as never, audit as never);

    const result = await settlementService.exportDraftExcel("settlement-1", "contract-staff-1");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result.buffer as unknown as ExcelJS.Buffer);

    expect(result.fileName).toBe("JS-2026-019-结算单-草稿.xlsx");
    expect(workbook.getWorksheet("结算单")?.getCell("A2").value).toBe("草稿");
    expect(workbook.getWorksheet("结算单")?.pageSetup.orientation).toBe("landscape");
    expect(workbook.getWorksheet("结算单")?.getRow(10).values).toEqual([
      undefined,
      1,
      "合同清单项",
      "钢筋材料",
      "吨",
      "1.23",
      "4.56",
      "4.04",
      "13%",
      "5.61",
      "4.96",
      "0.65",
      "本期完成"
    ]);
  });

  it("rejects draft settlement Excel export when the export service is unavailable", async () => {
    await expect(service.exportDraftExcel("settlement-1", "contract-staff-1")).rejects.toThrow(
      "结算明细表导出服务暂不可用，请稍后重试或联系管理员"
    );
  });

  it("rejects draft settlement Excel export when the settlement is missing", async () => {
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue(null)
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const settlementService = new SettlementService(prisma as never, audit as never);

    await expect(settlementService.exportDraftExcel("settlement-missing", "contract-staff-1")).rejects.toThrow(
      "结算单不存在，无法导出结算明细表。请刷新结算台账后重试"
    );
  });

  it("rejects draft settlement Excel export after the draft stage with BadRequestException (400)", async () => {
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          status: "effective"
        })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const settlementService = new SettlementService(prisma as never, audit as never);

    await expect(settlementService.exportDraftExcel("settlement-1", "contract-staff-1")).rejects.toMatchObject({
      status: 400,
      message: "已生效结算不支持导出草稿表格，请下载正式归档件"
    });

    tx.settlement.findUnique.mockResolvedValueOnce({ id: "settlement-2", status: "partially_paid" });
    await expect(settlementService.exportDraftExcel("settlement-2", "contract-staff-1")).rejects.toMatchObject({
      status: 400,
      message: "已生效结算不支持导出草稿表格，请下载正式归档件"
    });

    for (const status of ["draft", "rejected", "withdrawn"]) {
      tx.settlement.findUnique.mockResolvedValueOnce({ id: `settlement-${status}`, status });
      await expect(settlementService.exportDraftExcel(`settlement-${status}`, "contract-staff-1")).rejects.toMatchObject({
        status: 400,
        message: "当前结算单不是审批中或审批退回状态，不能导出草稿明细表。请在结算发起或退回后再导出"
      });
    }
  });

  it("allows draft settlement Excel export for in_approval settlements matching the 审批中 status label", async () => {
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-in-approval",
          projectId: "project-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-1",
          code: "JS-2026-099",
          periodLabel: "2026-07",
          status: "in_approval",
          amountCents: 100_000n,
          payableAmountCents: 100_000n,
          paidAmountCents: 0n,
          isFinal: false,
          finalCumulativeAmountCents: null
        }),
        findMany: jest.fn().mockResolvedValue([])
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          code: "HT-2026-009",
          name: "测试合同",
          counterparty: "测试乙方",
          companyEntityName: "测试甲方"
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          name: "测试项目"
        })
      },
      settlementLine: {
        findMany: jest.fn().mockResolvedValue([])
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(null)
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const settlementService = new SettlementService(prisma as never, audit as never);

    const result = await settlementService.exportDraftExcel("settlement-in-approval", "contract-staff-1");
    expect(result.fileName).toBe("JS-2026-099-结算单-草稿.xlsx");
  });

  it("exports approval signature rows with frozen node names, role labels, and approver names", async () => {
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          projectId: "project-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-1",
          code: "JS-2026-019",
          periodLabel: "2026-06",
          status: "approval_pending",
          amountCents: 1_000_000n,
          payableAmountCents: 800_000n,
          paidAmountCents: 0n,
          isFinal: false,
          finalCumulativeAmountCents: null
        }),
        findMany: jest.fn().mockResolvedValue([])
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          code: "HT-2026-009",
          name: "幕墙分包合同",
          counterparty: "上海示例劳务有限公司",
          companyEntityName: "建工智管工程有限公司"
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          name: "总部综合楼"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 1,
          frozenNodes: [
            { name: "物资员", mode: "any", roleKeys: ["material_staff"] },
            {
              name: "合同部主管 + 预算部主管",
              mode: "all",
              roleKeys: ["contract_director", "budget_director"]
            }
          ]
        })
      },
      approvalActionLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([
          {
            action: "approve",
            actorUserId: "material-staff-1",
            comment: "数量属实",
            createdAt: new Date("2026-07-03T09:00:00.000Z"),
            metadata: {
              nodeName: "物资员",
              roleKey: "material_staff",
              roleName: "物资员",
              approverName: "王材料"
            }
          },
          {
            action: "approve",
            actorUserId: "contract-director-1",
            approvedRoleKey: "contract_director",
            comment: "同意",
            createdAt: new Date("2026-07-03T10:00:00.000Z"),
            metadata: {
              nodeName: "合同部主管 + 预算部主管",
              roleKey: "contract_director",
              roleName: "合同部主管",
              approverName: "李合同"
            }
          }
        ])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "employee" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "material-staff-1", name: "王材料", signatureFileId: null },
          { id: "contract-director-1", name: "李合同", signatureFileId: null }
        ])
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const settlementService = new SettlementService(prisma as never, audit as never);

    const result = await settlementService.exportDraftExcel("settlement-1", "contract-staff-1");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result.buffer as unknown as ExcelJS.Buffer);
    const rows = workbook.getWorksheet("结算单")?.getSheetValues() as ExcelJS.CellValue[][];

    expect(rows.some((row) => row?.includes("物资员") && row.includes("未记录"))).toBe(true);
    expect(rows.some((row) => row?.includes("王材料") && row.includes("数量属实"))).toBe(true);
    expect(
      rows.some(
        (row) =>
          row?.includes("合同部主管 + 预算部主管") &&
          row.includes("合同部主管") &&
          row.includes("李合同")
      )
    ).toBe(true);
    expect(
      rows.some((row) => Array.isArray(row) && row[2] === "审批角色" && row[3] === "李合同")
    ).toBe(false);
    expect(rows.flat()).not.toContain("contract-director-1");
  });

  it("refuses a historical archive without final approval evidence", async () => {
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          projectId: "project-1",
          contractId: "contract-1",
          code: "JS-2026-019",
          periodLabel: "2026-06",
          status: "approved_pending_archive",
          amountCents: 1_000_000n,
          payableAmountCents: 800_000n,
          paidAmountCents: 0n,
          isFinal: false
        }),
        findMany: jest.fn().mockResolvedValue([
          { amountCents: 300_000n }
        ])
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          code: "HT-2026-009",
          name: "幕墙分包合同",
          counterparty: "上海示例劳务有限公司",
          companyEntityName: "建工智管工程有限公司"
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          name: "总部综合楼"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: "pdf-1" })
      },
      archiveRecord: {
        create: jest.fn().mockResolvedValue({ id: "archive-1" })
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const files = {
      uploadPrivateFile: jest.fn().mockResolvedValue({ id: "file-generated" })
    };
    const settlementService = new SettlementService(
      prisma as never,
      audit as never,
      undefined,
      files as never
    );

    await expect(settlementService.generatePdfArchive("settlement-1", "contract-staff-1")).rejects.toThrow("仅最终审批通过");
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
    expect(tx.pdfDocument.create).not.toHaveBeenCalled();
  });

  it("rejects settlement PDF generation when the archive already exists", async () => {
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          code: "JS-2026-019",
          periodLabel: "2026-06",
          status: "effective",
          amountCents: 1_000_000n,
          payableAmountCents: 800_000n,
          paidAmountCents: 0n
        })
      },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue({ id: "pdf-existing" })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const files = {
      uploadPrivateFile: jest.fn()
    };
    const settlementService = new SettlementService(
      prisma as never,
      audit as never,
      undefined,
      files as never
    );

    await expect(
      settlementService.generatePdfArchive("settlement-1", "contract-staff-1")
    ).rejects.toThrow("结算归档 PDF 已生成，请勿重复生成");
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
  });

  it("结算归档 PDF 服务不可用时给出中文业务提示", async () => {
    const settlementService = new SettlementService(undefined as never, audit as never);

    await expect(
      settlementService.generatePdfArchive("settlement-1", "contract-staff-1")
    ).rejects.toThrow("结算归档 PDF 服务暂不可用，请稍后重试或联系管理员");
  });

  it("结算归档 PDF 文件服务不可用时给出中文业务提示", async () => {
    const prisma = {
      $transaction: jest.fn()
    };
    const settlementService = new SettlementService(prisma as never, audit as never);

    await expect(
      settlementService.generatePdfArchive("settlement-1", "contract-staff-1")
    ).rejects.toThrow("结算归档 PDF 文件服务暂不可用，请稍后重试或联系管理员");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("结算单不存在时不能生成归档 PDF", async () => {
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      pdfDocument: {
        findFirst: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const files = {
      uploadPrivateFile: jest.fn()
    };
    const settlementService = new SettlementService(
      prisma as never,
      audit as never,
      undefined,
      files as never
    );

    await expect(
      settlementService.generatePdfArchive("settlement-missing", "contract-staff-1")
    ).rejects.toThrow("未找到结算单，请刷新结算台账后重试");
    expect(tx.pdfDocument.findFirst).not.toHaveBeenCalled();
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
  });

  it.each([
    ["关联合同", null, { id: "project-1", name: "总部综合楼" }, "未找到结算关联合同，请刷新结算台账后重试"],
    [
      "所属项目",
      {
        id: "contract-1",
        code: "HT-2026-009",
        name: "幕墙分包合同",
        counterparty: "上海示例劳务有限公司",
        companyEntityName: "建工智管工程有限公司"
      },
      null,
      "未找到结算所属项目，请刷新结算台账后重试"
    ]
  ])("结算%s缺失时不能生成归档 PDF", async (_, contract, project, message) => {
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          projectId: "project-1",
          contractId: "contract-1",
          code: "JS-2026-019",
          periodLabel: "2026-06",
          status: "approved_pending_archive",
          amountCents: 1_000_000n,
          payableAmountCents: 800_000n,
          paidAmountCents: 0n,
          isFinal: false
        }),
        findMany: jest.fn().mockResolvedValue([])
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue(contract)
      },
      project: {
        findUnique: jest.fn().mockResolvedValue(project)
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue(null)
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const files = {
      uploadPrivateFile: jest.fn()
    };
    const settlementService = new SettlementService(
      prisma as never,
      audit as never,
      undefined,
      files as never
    );

    await expect(
      settlementService.generatePdfArchive("settlement-1", "contract-staff-1")
    ).rejects.toThrow(message);
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
  });

  it("结算单状态尚不支持时不能生成归档 PDF", async () => {
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          status: "approval_pending"
        })
      },
      pdfDocument: {
        findFirst: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const files = {
      uploadPrivateFile: jest.fn()
    };
    const settlementService = new SettlementService(
      prisma as never,
      audit as never,
      undefined,
      files as never
    );

    await expect(
      settlementService.generatePdfArchive("settlement-1", "contract-staff-1")
    ).rejects.toThrow("当前结算单尚不能生成归档 PDF，请先完成审批或归档确认");
    expect(tx.pdfDocument.findFirst).not.toHaveBeenCalled();
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
  });

  it("does not confirm a settlement archive when the confirmation password is wrong", async () => {
    auth.confirmPassword.mockRejectedValueOnce(new Error("当前密码不正确，请重新输入"));
    const prisma = {
      $transaction: jest.fn()
    };
    const settlementService = new SettlementService(prisma as never, audit as never, auth as never);

    await expect(
      settlementService.confirmArchiveFile("settlement-1", "user-contract-director", {
        archiveFileId: "settlement-archive-file-1",
        confirmationPassword: "wrong-password"
      })
    ).rejects.toThrow("当前密码不正确，请重新输入");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("permanently removes retired legacy settlement approval write methods", () => {
    for (const m of ["reviewApproval","withdrawApproval","remindApproval","transferApproval","delegateApproval"]) {
      expect(m in SettlementService.prototype).toBe(false);
    }
  });

  it("P0-9: loadSettlementDocumentInput resolves companyEntityName from contractVersion.affiliateNameSnapshot and companyEntityNameSnapshot", async () => {
    const baseTx = (version: Record<string, unknown>) => ({
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "set-aff-1",
          projectId: "proj-1",
          contractId: "c-aff-1",
          contractVersionId: "cv-aff-1",
          code: "JS-BW-001",
          periodLabel: "2026-11",
          status: "draft",
          amountCents: 500_000n,
          finalCumulativeAmountCents: null,
          payableAmountCents: 500_000n,
          isFinal: false,
          governanceVersion: 0,
          invoiceTypeSnapshot: "vat_special",
          taxFactRevisionSnapshot: 1,
          fieldReviewerRoleKey: "material_staff"
        }),
        findMany: jest.fn().mockResolvedValue([])
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-aff-1",
          code: "HT-BW-001",
          name: "表外混凝土采购合同",
          contractTypeKey: "material_purchase",
          counterparty: "成都砼业公司",
          companyEntityName: null
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "锦江示范项目" })
      },
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(null) },
      contractVersion: { findUnique: jest.fn().mockResolvedValue(version) },
      settlementLine: { findMany: jest.fn().mockResolvedValue([]) },
      contractTaxFactRevision: { findFirst: jest.fn().mockResolvedValue(null) }
    });

    const service = new SettlementService({} as never, audit as never);
    const load = (service as unknown as {
      loadSettlementDocumentInput: (tx: unknown, id: string, draftHistory?: boolean) => Promise<{ companyEntityName: string }>;
    }).loadSettlementDocumentInput.bind(service);

    const affiliateResult = await load(
      baseTx({
        invoiceType: "vat_special",
        taxMode: "single_rate",
        defaultTaxRatePercent: new Prisma.Decimal("13"),
        taxFactRevision: 1,
        signingSubjectType: "affiliate",
        affiliateNameSnapshot: "中铁总包施工企业",
        companyEntityNameSnapshot: null
      }),
      "set-aff-1",
      true
    );
    expect(affiliateResult.companyEntityName).toBe("中铁总包施工企业");

    const insideResult = await load(
      baseTx({
        invoiceType: "vat_special",
        taxMode: "single_rate",
        defaultTaxRatePercent: new Prisma.Decimal("13"),
        taxFactRevision: 1,
        signingSubjectType: "our_company",
        affiliateNameSnapshot: null,
        companyEntityNameSnapshot: "四川建工智管工程有限公司"
      }),
      "set-aff-1",
      true
    );
    expect(insideResult.companyEntityName).toBe("四川建工智管工程有限公司");
  });

});
