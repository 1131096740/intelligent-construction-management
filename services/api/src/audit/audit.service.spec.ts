import { AuditService } from "./audit.service";
import { matchesAuditActionCategory, resolveAuditActionLabel } from "./audit-format";

describe("AuditService", () => {
  it("identifies deleted drafts from retained audit metadata without exposing private file data", async () => {
    const service = new AuditService({
      auditLog: { findMany: jest.fn().mockResolvedValue([{ id: "deletion-audit", actorUserId: "user-1", action: "expense_claim.draft.delete", businessType: "expense_claim", businessId: "deleted-claim", createdAt: new Date(), metadata: { code: "BX-2026-001", files: [{ id: "secret-file-id", objectKey: "private-key" }] } }]) },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "user-1", name: "经办人" }]) }
    } as never);
    const result = await service.listRecent();
    expect(result.rows[0]).toMatchObject({ action: "删除费用草稿", businessType: "费用申请", businessTarget: "BX-2026-001" });
    expect(JSON.stringify(result)).not.toContain("private-key");
    expect(JSON.stringify(result)).not.toContain("secret-file-id");
  });

  it("lists recent audit logs with actor names and summary counts", async () => {
    const prisma = {
      auditLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "audit-1",
            actorUserId: "user-1",
            action: "file.download",
            businessType: "file",
            businessId: "file-1",
            ipAddress: "127.0.0.1",
            metadata: { fileId: "file-1" },
            createdAt: new Date("2026-07-01T08:00:00.000Z")
          },
          {
            id: "audit-2",
            actorUserId: null,
            action: "auth.login",
            businessType: null,
            businessId: null,
            ipAddress: null,
            metadata: null,
            createdAt: new Date("2026-07-01T07:00:00.000Z")
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "user-1", name: "张三" }])
      }
    };
    const service = new AuditService(prisma as never);

    const result = await service.listRecent("50");

    expect(prisma.auditLog.findMany).toHaveBeenCalledWith({
      take: 50,
      orderBy: { createdAt: "desc" }
    });
    expect(result.rows[0]).toMatchObject({
      id: "audit-1",
      actor: "张三",
      action: "实际下载",
      actionTone: "warning",
      businessTarget: "相关业务",
      resultRisk: "需复核"
    });
    expect(result.rows[1].actor).toBe("系统");
    expect(result.summary).toMatchObject({ total: 2, login: 1, file: 1 });
  });

  it("lists file download audits with reason and sanitized trace details", async () => {
    const prisma = {
      auditLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "audit-ticket-1",
            actorUserId: "user-1",
            action: "file.download.ticket",
            businessType: "file_object",
            businessId: "file-1",
            ipAddress: null,
            metadata: {
              downloadReason: "合同归档复核",
              expiresAt: "2026-07-01T08:05:00.000Z",
              token: "secret-token",
              cosUrl: "https://cos.example.com/private"
            },
            createdAt: new Date("2026-07-01T08:00:00.000Z")
          },
          {
            id: "audit-download-1",
            actorUserId: "user-1",
            action: "file.download",
            businessType: "file_object",
            businessId: "file-1",
            ipAddress: "127.0.0.1",
            metadata: {
              originalName: "HT-2026-001.pdf",
              sizeBytes: 1024,
              downloadReason: "合同归档复核",
              downloadUrl: "/files/file-1/download?token=secret-token"
            },
            createdAt: new Date("2026-07-01T08:01:00.000Z")
          },
          {
            id: "audit-approval-form-1",
            actorUserId: "user-1",
            action: "approval.form.download",
            businessType: "approval_instance",
            businessId: "approval-1",
            ipAddress: "127.0.0.1",
            metadata: {
              originalName: "合同审批单.pdf",
              downloadReason: "领导复核"
            },
            createdAt: new Date("2026-07-01T08:02:00.000Z")
          },
          {
            id: "audit-settlement-approval-1",
            actorUserId: "user-1",
            action: "settlement.approval_pdf.download",
            businessType: "settlement",
            businessId: "settlement-1",
            ipAddress: "127.0.0.1",
            metadata: {
              originalName: "结算审批单.pdf",
              downloadReason: "结算归档复核"
            },
            createdAt: new Date("2026-07-01T08:03:00.000Z")
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "user-1", name: "张三" }])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "file-1",
            originalName: "HT-2026-001.pdf",
            mimeType: "application/pdf",
            sizeBytes: 1024
          }
        ])
      }
    };
    const service = new AuditService(prisma as never);

    const result = await service.listFileDownloads("20");

    expect(prisma.auditLog.findMany).toHaveBeenCalledWith({
      take: 20,
      orderBy: { createdAt: "desc" },
      where: {
        OR: [
          {
            action: {
              in: expect.arrayContaining([
                "file.download.ticket",
                "file.download",
                "file.download.package",
                "approval.form.download",
                "approval.form.batch_download",
                "settlement.approval_pdf.download",
                "archive.bundle.download"
              ])
            }
          },
          { action: { endsWith: ".export" } }
        ]
      }
    });
    expect(result.rows[0]).toMatchObject({
      id: "audit-ticket-1",
      actor: "张三",
      action: "生成下载票据",
      fileName: "HT-2026-001.pdf",
      downloadReason: "合同归档复核",
      actionKind: "ticket",
      businessType: "文件",
      businessTarget: "相关业务",
      auditNote: "已按权限记录，未返回文件链接或访问凭证"
    });
    expect(result.rows.map((row) => row.action)).toEqual([
      "生成下载票据",
      "实际下载",
      "审批单下载",
      "结算单下载"
    ]);
    expect(JSON.stringify(result.rows)).not.toContain("secret-token");
    expect(JSON.stringify(result.rows)).not.toContain("cos.example.com");
    expect(result.summary).toEqual({
      total: 4,
      ticket: 1,
      downloaded: 1,
      missingReason: 0
    });
  });

  it("redacts sensitive metadata from generic audit trace output", async () => {
    const prisma = {
      auditLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "audit-1",
            actorUserId: null,
            action: "file.download.ticket",
            businessType: null,
            businessId: null,
            ipAddress: null,
            metadata: {
              downloadReason: "合同归档复核",
              token: "secret-token",
              downloadUrl: "/files/file-1/download?token=secret-token"
            },
            createdAt: new Date("2026-07-01T08:00:00.000Z")
          }
        ])
      },
      user: {
        findMany: jest.fn()
      }
    };
    const service = new AuditService(prisma as never);

    const result = await service.listRecent("1");

    expect(result.rows[0].trace).toBe("审计详情已留存");
    expect(result.rows[0].trace).not.toContain("secret-token");
    expect(result.rows[0].trace).not.toContain("/files/file-1/download");
    expect(result.rows[0].summary).not.toContain("secret-token");
    expect(result.rows[0].summary).not.toContain("/files/file-1/download");
  });

  it("auto-captures real client IP and normalized User-Agent from request context during record()", async () => {
    const create = jest.fn().mockResolvedValue({ id: "audit-ctx-1" });
    const service = new AuditService();
    const { runWithRequestContext } = await import("../common/request-id");

    await runWithRequestContext(
      {
        requestId: "REQ-ABC123",
        ipAddress: "118.122.45.9",
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36"
      },
      async () => {
        await service.record(
          { auditLog: { create } } as never,
          {
            actorUserId: "user-1",
            action: "auth.login",
            businessType: "user",
            businessId: "user-1"
          }
        );
      }
    );

    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "user-1",
        action: "auth.login",
        ipAddress: "118.122.45.9",
        userAgent: expect.stringContaining("Chrome/128.0.0.0")
      })
    });
  });

  it("formats plain-Chinese summaries and concise device labels for bundles, exports, and mass-download alerts", async () => {
    const prisma = {
      auditLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "audit-alert-1",
            actorUserId: "user-1",
            action: "security.mass_download_alert",
            businessType: "user",
            businessId: "user-1",
            ipAddress: "118.122.45.9",
            userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 MicroMessenger/8.0.50",
            metadata: { windowMinutes: 10, fileCount: 24, totalBytes: 120 * 1024 * 1024 },
            createdAt: new Date("2026-12-10T09:00:00.000Z")
          },
          {
            id: "audit-bundle-1",
            actorUserId: "user-1",
            action: "archive.bundle.download",
            businessType: "project",
            businessId: "proj-1",
            ipAddress: "118.122.45.9",
            userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36",
            metadata: { fileCount: 18, totalBytes: 8 * 1024 * 1024 },
            createdAt: new Date("2026-12-10T08:55:00.000Z")
          },
          {
            id: "audit-export-1",
            actorUserId: "user-1",
            action: "contract.ledger.export",
            businessType: "contract",
            businessId: null,
            ipAddress: "118.122.45.9",
            userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36 Edg/128.0.0.0",
            metadata: { exportedRows: 128 },
            createdAt: new Date("2026-12-10T08:50:00.000Z")
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "user-1", name: "张经理" }])
      }
    };
    const service = new AuditService(prisma as never);
    const result = await service.listRecent("10");

    expect(result.rows[0]).toMatchObject({
      action: "异常批量下载实时告警",
      resultRisk: "高风险预警",
      riskTone: "danger",
      deviceLabel: "微信内置浏览器 / iOS"
    });
    expect(result.rows[0].summary).toContain("安全告警");
    expect(result.rows[0].summary).toContain("24 份文件");
    expect(result.rows[1]).toMatchObject({
      action: "档案打包下载",
      deviceLabel: "Chrome / macOS"
    });
    expect(result.rows[1].summary).toContain("打包下载");
    expect(result.rows[1].summary).toContain("18 份");
    expect(result.rows[2]).toMatchObject({
      action: "导出合同台账",
      deviceLabel: "Edge / Windows"
    });
    expect(result.rows[2].summary).toContain("128 行");
  });

  it("recognizes file.preview, PDF/attachment reads, relationship ledger export, write freeze state, and exportedRows/rowCount/rows metadata", async () => {
    const prisma = {
      auditLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "a-preview",
            actorUserId: "user-1",
            action: "file.preview",
            businessType: "file",
            businessId: "file-preview-1",
            ipAddress: "127.0.0.1",
            metadata: { originalName: "设计变更附图.pdf", sizeBytes: 2048 },
            createdAt: new Date("2026-12-11T09:00:00.000Z")
          },
          {
            id: "a-rich-pdf",
            actorUserId: "user-1",
            action: "contract.rich_body.pdf.read",
            businessType: "contract_version",
            businessId: "cv-1",
            ipAddress: "127.0.0.1",
            metadata: { revision: 2 },
            createdAt: new Date("2026-12-11T08:59:00.000Z")
          },
          {
            id: "a-stmt-pdf",
            actorUserId: "user-1",
            action: "contract.counterparty_statement.pdf",
            businessType: "contract",
            businessId: "contract-1",
            ipAddress: "127.0.0.1",
            metadata: { contractCode: "HT-2026-088" },
            createdAt: new Date("2026-12-11T08:58:00.000Z")
          },
          {
            id: "a-takeover-file",
            actorUserId: "user-1",
            action: "contract_takeover.simple.file.read",
            businessType: "contract_takeover",
            businessId: "tk-1",
            ipAddress: "127.0.0.1",
            metadata: { fileId: "scan-file-1", originalName: "历史盖章件.pdf", sizeBytes: 4096 },
            createdAt: new Date("2026-12-11T08:57:00.000Z")
          },
          {
            id: "a-simple-file",
            actorUserId: "user-1",
            action: "contract.simple.file.read",
            businessType: "contract_version",
            businessId: "cv-2",
            ipAddress: "127.0.0.1",
            metadata: { fileId: "att-file-1" },
            createdAt: new Date("2026-12-11T08:56:00.000Z")
          },
          {
            id: "a-rel-export",
            actorUserId: "user-1",
            action: "contract.relationship_ledger.export",
            businessType: "contract_ledger",
            businessId: null,
            ipAddress: "127.0.0.1",
            metadata: { rows: 17 },
            createdAt: new Date("2026-12-11T08:55:00.000Z")
          },
          {
            id: "a-fund-export",
            actorUserId: "user-1",
            action: "fund_flow.export",
            businessType: "fund_flow",
            businessId: null,
            ipAddress: "127.0.0.1",
            metadata: { rowCount: 42 },
            createdAt: new Date("2026-12-11T08:54:00.000Z")
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "user-1", name: "李四" }])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          { id: "file-preview-1", originalName: "设计变更附图.pdf" },
          { id: "scan-file-1", originalName: "历史盖章件.pdf" },
          { id: "att-file-1", originalName: "资质附件.pdf" }
        ])
      }
    };
    const service = new AuditService(prisma as never);
    const downloads = await service.listFileDownloads("20");

    expect(downloads.summary).toEqual({
      total: 7,
      ticket: 0,
      downloaded: 7,
      missingReason: 0
    });
    expect(downloads.rows.map((r) => r.action)).toEqual([
      "在线预览文件",
      "读取合同正文 PDF",
      "导出工程款对账单 PDF",
      "读取历史合同扫描件",
      "读取合同附件",
      "导出合同关联台账",
      "导出资金流水"
    ]);
    expect(downloads.rows[3]).toMatchObject({ fileName: "历史盖章件.pdf", actionKind: "download" });
    expect(downloads.rows[4]).toMatchObject({ fileName: "资质附件.pdf", actionKind: "download" });
    expect(downloads.rows[5].fileName).toBe("导出合同关联台账（17 行）");
    expect(downloads.rows[6].fileName).toBe("导出资金流水（42 行）");

    const freezePrisma = {
      auditLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "a-freeze",
            actorUserId: "user-1",
            action: "system.write_freeze.state",
            businessType: "operational_write_freeze",
            businessId: "global",
            ipAddress: "127.0.0.1",
            metadata: { mode: "frozen", reason: "盘点维护" },
            createdAt: new Date("2026-12-11T09:05:00.000Z")
          },
          {
            id: "a-rel-recent",
            actorUserId: "user-1",
            action: "contract.relationship_ledger.export",
            businessType: "contract_ledger",
            businessId: null,
            ipAddress: "127.0.0.1",
            metadata: { rows: 17 },
            createdAt: new Date("2026-12-11T09:04:00.000Z")
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "user-1", name: "李四" }])
      }
    };
    const recent = await new AuditService(freezePrisma as never).listRecent("10");
    expect(recent.rows[0].action).toBe("调整系统写入冻结状态");
    expect(recent.rows[0].businessType).toBe("系统写入冻结保护");
    expect(recent.rows[0].summary).toContain("开启系统写入冻结保护");
    expect(recent.rows[0].summary).toContain("盘点维护");
    expect(recent.rows[1].summary).toContain("17 行");
  });

  it("includes approval preview, counterparty scan read, settlement downloads, takeover/bill exports, and count row alignment", async () => {
    const prisma = {
      auditLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "a-form-preview",
            actorUserId: "user-1",
            action: "approval.form.preview",
            businessType: "contract_version",
            businessId: "cv-1",
            ipAddress: "127.0.0.1",
            metadata: { approvalInstanceId: "inst-1", businessCode: "HT-2026-009" },
            createdAt: new Date("2026-12-13T10:00:00.000Z")
          },
          {
            id: "a-scan-read",
            actorUserId: "user-1",
            action: "contract.rich_body.counterparty_scan.read",
            businessType: "contract_version",
            businessId: "cv-1",
            ipAddress: "127.0.0.1",
            metadata: { fileId: "file-scan-1" },
            createdAt: new Date("2026-12-13T09:59:00.000Z")
          },
          {
            id: "a-attach-tpl",
            actorUserId: "user-1",
            action: "settlement.attachment_template.download",
            businessType: "settlement",
            businessId: "set-1",
            ipAddress: "127.0.0.1",
            metadata: { templateKey: "receipt-form", fileName: "结算收据签字模板.xlsx" },
            createdAt: new Date("2026-12-13T09:58:00.000Z")
          },
          {
            id: "a-import-tpl",
            actorUserId: "user-1",
            action: "settlement.import.template.download",
            businessType: "contract_version",
            businessId: "cv-1",
            ipAddress: "127.0.0.1",
            metadata: { projectId: "proj-1", sourceRowCount: 5 },
            createdAt: new Date("2026-12-13T09:57:00.000Z")
          },
          {
            id: "a-import-err",
            actorUserId: "user-1",
            action: "settlement.import.errors.download",
            businessType: "settlement_import",
            businessId: "imp-1",
            ipAddress: "127.0.0.1",
            metadata: { projectId: "proj-1", errorCount: 2 },
            createdAt: new Date("2026-12-13T09:56:00.000Z")
          },
          {
            id: "a-import-res",
            actorUserId: "user-1",
            action: "settlement.import.result.download",
            businessType: "settlement_import",
            businessId: "imp-1",
            ipAddress: "127.0.0.1",
            metadata: { projectId: "proj-1", status: "applied", selectedCount: 4, errorCount: 0 },
            createdAt: new Date("2026-12-13T09:55:00.000Z")
          },
          {
            id: "a-bill-export",
            actorUserId: "user-1",
            action: "contract.bill.export",
            businessType: "contract_bill",
            businessId: "bill-1",
            ipAddress: "127.0.0.1",
            metadata: { rowCount: 15 },
            createdAt: new Date("2026-12-13T09:54:00.000Z")
          },
          {
            id: "a-takeover-ledger",
            actorUserId: "user-1",
            action: "contract.takeover.ledger.export",
            businessType: "contract_takeover_ledger",
            businessId: "proj-1",
            ipAddress: "127.0.0.1",
            metadata: { exportedRows: 9 },
            createdAt: new Date("2026-12-13T09:53:00.000Z")
          },
          {
            id: "a-takeover-detail",
            actorUserId: "user-1",
            action: "contract.takeover.detail.export",
            businessType: "contract_takeover",
            businessId: "takeover-1",
            ipAddress: "127.0.0.1",
            metadata: { pricingRows: 3, taxRevisionRows: 1 },
            createdAt: new Date("2026-12-13T09:52:00.000Z")
          },
          {
            id: "a-count-export",
            actorUserId: "user-1",
            action: "custom.ledger.export",
            businessType: "contract_ledger",
            businessId: null,
            ipAddress: "127.0.0.1",
            metadata: { count: 23 },
            createdAt: new Date("2026-12-13T09:51:00.000Z")
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "user-1", name: "王五" }])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([{ id: "file-scan-1", originalName: "乙方盖章回传件.pdf" }])
      }
    };

    const service = new AuditService(prisma as never);
    const downloads = await service.listFileDownloads("20");

    expect(prisma.fileObject.findMany).toHaveBeenCalledWith({
      where: { id: { in: ["file-scan-1"] } },
      select: { id: true, originalName: true }
    });
    expect(downloads.summary).toEqual({
      total: 10,
      ticket: 0,
      downloaded: 10,
      missingReason: 0
    });
    expect(downloads.rows[0]).toMatchObject({
      action: "在线预览审批单",
      actionKind: "download",
      downloadReason: "在线预览",
      businessTarget: "HT-2026-009"
    });
    expect(downloads.rows[0].summary).toContain("在线预览「HT-2026-009」");
    expect(downloads.rows[1]).toMatchObject({
      action: "读取乙方盖章回传件",
      actionKind: "download",
      fileName: "乙方盖章回传件.pdf",
      downloadReason: "查看乙方盖章回传件"
    });
    expect(downloads.rows[2]).toMatchObject({
      action: "下载结算附件模板",
      actionKind: "download",
      fileName: "结算收据签字模板.xlsx",
      downloadReason: "下载结算附件模板"
    });
    expect(downloads.rows[3]).toMatchObject({
      action: "下载结算导入模板",
      fileName: "本期结算导入模板.xlsx",
      downloadReason: "下载结算导入模板"
    });
    expect(downloads.rows[4]).toMatchObject({
      action: "下载结算导入错误明细",
      fileName: "结算导入错误.xlsx",
      downloadReason: "下载结算导入错误明细"
    });
    expect(downloads.rows[5]).toMatchObject({
      action: "下载结算导入结果",
      fileName: "结算导入结果.xlsx",
      downloadReason: "下载结算导入结果"
    });
    expect(downloads.rows[6]).toMatchObject({
      action: "导出合同清单",
      businessType: "合同清单",
      fileName: "导出合同清单（15 行）",
      downloadReason: "台账导出（15 行）"
    });
    expect(downloads.rows[7]).toMatchObject({
      action: "导出历史合同接管台账",
      fileName: "导出历史合同接管台账（9 行）",
      downloadReason: "台账导出（9 行）"
    });
    expect(downloads.rows[8]).toMatchObject({
      action: "导出历史合同接管明细",
      fileName: "导出历史合同接管明细",
      downloadReason: "台账导出"
    });
    expect(downloads.rows[9]).toMatchObject({
      fileName: "导出业务台账（23 行）",
      downloadReason: "台账导出（23 行）"
    });

    const recentArchivePrisma = {
      auditLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "a-pdf-gen-1",
            actorUserId: "user-1",
            action: "contract.pdf_archive.generate",
            businessType: "contract_version",
            businessId: "cv-1",
            ipAddress: "127.0.0.1",
            metadata: { code: "HT-2026-011", fileId: "file-pdf-1" },
            createdAt: new Date("2026-12-13T10:05:00.000Z")
          },
          {
            id: "a-pdf-gen-2",
            actorUserId: "user-1",
            action: "settlement.pdf_archive.generate",
            businessType: "settlement",
            businessId: "set-1",
            ipAddress: "127.0.0.1",
            metadata: { code: "JS-2026-011", fileId: "file-pdf-2" },
            createdAt: new Date("2026-12-13T10:04:00.000Z")
          },
          {
            id: "a-pdf-gen-3",
            actorUserId: "user-1",
            action: "project_expense.finance_pdf.archive",
            businessType: "project_expense_request",
            businessId: "exp-1",
            ipAddress: "127.0.0.1",
            metadata: { code: "FY-2026-011", fileId: "file-pdf-3" },
            createdAt: new Date("2026-12-13T10:03:00.000Z")
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "user-1", name: "王五" }])
      }
    };
    const recentLogs = await new AuditService(recentArchivePrisma as never).listRecent("10");
    expect(recentLogs.rows[0].action).toBe("生成合同归档 PDF");
    expect(recentLogs.rows[0].summary).toContain("生成合同归档 PDF");
    expect(recentLogs.rows[1].action).toBe("生成结算归档 PDF");
    expect(recentLogs.rows[2].action).toBe("生成项目费用财务入账凭证 PDF");
    expect(recentLogs.rows[2].businessType).toBe("项目费用申请");
  });

  it("resolves direct targetPath for non-redacted business records while keeping redacted and deleted drafts null", async () => {
    const prisma = {
      auditLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "a-exp",
            actorUserId: "user-1",
            action: "expense_claim.submit",
            businessType: "expense_claim",
            businessId: "claim-1",
            metadata: { code: "BX-2026-010" },
            createdAt: new Date("2026-12-15T05:00:00.000Z")
          },
          {
            id: "a-spot",
            actorUserId: "user-1",
            action: "spot_procurement.submit",
            businessType: "spot_procurement",
            businessId: "sp-1",
            metadata: { code: "LX-2026-010" },
            createdAt: new Date("2026-12-15T04:00:00.000Z")
          },
          {
            id: "a-tca",
            actorUserId: "user-1",
            action: "temporary_contract_advance.create",
            businessType: "temporary_contract_advance",
            businessId: "tca-1",
            metadata: { code: "ZFK-2026-010" },
            createdAt: new Date("2026-12-15T03:00:00.000Z")
          },
          {
            id: "a-redacted",
            actorUserId: "user-1",
            action: "expense_claim.update",
            businessType: "expense_claim",
            businessId: "secret-claim-2",
            metadata: {},
            createdAt: new Date("2026-12-15T02:00:00.000Z")
          },
          {
            id: "a-deleted",
            actorUserId: "user-1",
            action: "expense_claim.draft.delete",
            businessType: "expense_claim",
            businessId: "deleted-claim-3",
            metadata: { code: "BX-DEL-001" },
            createdAt: new Date("2026-12-15T01:00:00.000Z")
          },
          {
            id: "a-retired-fm",
            actorUserId: "user-1",
            action: "fund_movement.create",
            businessType: "fund_movement",
            businessId: "fm-1",
            metadata: { code: "ZJYD-001" },
            createdAt: new Date("2026-12-15T00:30:00.000Z")
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "user-1", name: "测试人" }])
      }
    };
    const result = await new AuditService(prisma as never).listRecent("10");
    expect(result.rows.map((row) => [row.id, row.targetPath])).toEqual([
      ["a-exp", "/费用与报销/claim-1"],
      ["a-spot", "/零星采购/sp-1"],
      ["a-tca", "/待补合同暂付款/tca-1"],
      ["a-redacted", null],
      ["a-deleted", null],
      ["a-retired-fm", null]
    ]);
  });

  it("maps previously unmapped and drifted audit actions (permission, password, delegation, file denied) into plain-Chinese labels and sanitized summaries", async () => {
    const prisma = {
      auditLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "a-perm-create",
            actorUserId: "u-boss",
            action: "permission.user.create",
            businessType: "user",
            businessId: "u-new",
            metadata: { targetUserName: "李工", departmentName: "工程部", phone: "13900001234" },
            createdAt: new Date("2026-12-18T10:00:00.000Z")
          },
          {
            id: "a-pwd",
            actorUserId: "u-boss",
            action: "auth.password.change",
            businessType: "user",
            businessId: "u-boss",
            metadata: {},
            createdAt: new Date("2026-12-18T09:59:00.000Z")
          },
          {
            id: "a-dlg",
            actorUserId: "u-boss",
            action: "approval.delegation.create",
            businessType: "approval_delegation",
            businessId: "dlg-1",
            metadata: { toUserName: "王副总" },
            createdAt: new Date("2026-12-18T09:58:00.000Z")
          },
          {
            id: "a-denied",
            actorUserId: "u-emp",
            action: "file.access.denied",
            businessType: "file_object",
            businessId: "f-secret",
            metadata: { reasonCode: "access_denied", operation: "download_ticket", objectKey: "uploads/secret.pdf" },
            createdAt: new Date("2026-12-18T09:57:00.000Z")
          },
          {
            id: "a-arch-up",
            actorUserId: "u-boss",
            action: "contract.archive.upload",
            businessType: "contract_version",
            businessId: "cv-9",
            metadata: { contractCode: "HT-2026-099" },
            createdAt: new Date("2026-12-18T09:56:00.000Z")
          },
          {
            id: "a-pay-voucher",
            actorUserId: "u-boss",
            action: "payment.execution.voucher.attach",
            businessType: "payment",
            businessId: "pay-9",
            metadata: { code: "FK-2026-099" },
            createdAt: new Date("2026-12-18T09:55:00.000Z")
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u-boss", name: "张董事长" },
          { id: "u-emp", name: "普通员工" }
        ])
      }
    };
    const result = await new AuditService(prisma as never).listRecent("10");
    expect(result.rows.map((row) => row.action)).toEqual([
      "新增人员账号",
      "修改登录密码",
      "创建审批委托",
      "越权下载拦截",
      "上传合同归档文件",
      "补充上传付款凭证"
    ]);
    expect(result.rows[0].summary).toBe("张董事长 新增人员账号（人员：李工，部门：工程部）");
    expect(result.rows[0].summary).not.toContain("13900001234");
    expect(result.rows[1].summary).toBe("张董事长 修改了本人登录密码");
    expect(result.rows[2].summary).toBe("张董事长 创建了审批委托（被委托人：王副总）");
    expect(result.rows[2].businessType).toBe("审批委托");
    expect(result.rows[3]).toMatchObject({ actionTone: "danger", riskTone: "danger", resultRisk: "已拦截" });
    expect(result.rows[3].summary).toContain("已拦截 普通员工 的越权申请下载请求");
    expect(result.rows[3].summary).not.toContain("uploads/secret.pdf");
  });

  it("supports server-side pagination beyond 200 rows, projectId/name drilldown, keyword and actionCategory filters", async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: "audit-p11",
        actorUserId: "u-1",
        action: "contract.approval.approve",
        businessType: "contract",
        businessId: "contract-1",
        metadata: { projectId: "proj-uuid-1", code: "HT-2026-001" },
        createdAt: new Date("2026-12-18T10:00:00.000Z")
      }
    ]);
    const count = jest.fn()
      .mockResolvedValueOnce(280) // listWhere total
      .mockResolvedValueOnce(320) // scopeWhere total
      .mockResolvedValueOnce(15) // login
      .mockResolvedValueOnce(280) // approval
      .mockResolvedValueOnce(18) // file
      .mockResolvedValueOnce(7); // security
    const prisma = {
      auditLog: { findMany, count },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "u-1", name: "周工" }]) },
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: "proj-uuid-1", code: "JGXM-001", name: "生态河道治理工程" })
      },
      contract: { findMany: jest.fn().mockResolvedValue([{ id: "contract-1" }]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const result = await new AuditService(prisma as never).listRecent(undefined, {
      page: 11,
      pageSize: 25,
      projectId: "生态河道治理工程",
      actionCategory: "approval",
      keyword: "HT-2026"
    });

    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      skip: 250,
      take: 25,
      orderBy: { createdAt: "desc" }
    }));
    expect(result.total).toBe(280);
    expect(result.page).toBe(11);
    expect(result.pageSize).toBe(25);
    expect(result.project).toEqual({ id: "proj-uuid-1", code: "JGXM-001", name: "生态河道治理工程" });
    expect(result.summary).toEqual({ total: 320, login: 15, approval: 280, file: 18, security: 7 });
  });

  it("resolves targetPath and legacy/new businessType labels for contract_tax_fact_revision and operating_projection", async () => {
    const { resolveAuditBusinessTypeKeysByLabelOrKeyword } = await import("./audit-format");
    expect(resolveAuditBusinessTypeKeysByLabelOrKeyword("税务修订", true)).toEqual(["contract_tax_fact_revision"]);
    expect(resolveAuditBusinessTypeKeysByLabelOrKeyword("税务事实修订", true)).toEqual(["contract_tax_fact_revision"]);
    expect(resolveAuditBusinessTypeKeysByLabelOrKeyword("项目经营汇总", true)).toEqual(["operating_projection"]);
    expect(resolveAuditBusinessTypeKeysByLabelOrKeyword("经营投影", true)).toEqual(["operating_projection"]);
    expect(resolveAuditBusinessTypeKeysByLabelOrKeyword("税务事实")).toEqual(["contract_tax_fact_revision"]);
    expect(resolveAuditBusinessTypeKeysByLabelOrKeyword("投影")).toEqual(["operating_projection"]);

    const prisma = {
      auditLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "a-tax-1",
            actorUserId: "u-1",
            action: "contract.tax_fact_revision.submit",
            businessType: "contract_tax_fact_revision",
            businessId: "rev-1",
            metadata: { projectId: "proj-1", takeoverId: "tk-1", code: "SW-001" },
            createdAt: new Date("2026-12-20T09:00:00.000Z")
          },
          {
            id: "a-tax-2",
            actorUserId: "u-1",
            action: "contract.tax_fact_revision.submit",
            businessType: "contract_tax_fact_revision",
            businessId: "rev-2",
            metadata: { code: "SW-002" },
            createdAt: new Date("2026-12-20T08:55:00.000Z")
          },
          {
            id: "a-op-1",
            actorUserId: "u-1",
            action: "operating_projection.export",
            businessType: "operating_projection",
            businessId: "op-1",
            metadata: { projectId: "proj-2", code: "JY-001" },
            createdAt: new Date("2026-12-20T08:50:00.000Z")
          },
          {
            id: "a-op-2",
            actorUserId: "u-1",
            action: "operating_projection.export",
            businessType: "operating_projection",
            businessId: "op-2",
            metadata: { code: "JY-002" },
            createdAt: new Date("2026-12-20T08:45:00.000Z")
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "u-1", name: "周工" }])
      }
    };

    const result = await new AuditService(prisma as never).listRecent("10");
    expect(result.rows.map((row) => [row.id, row.businessType, row.targetPath])).toEqual([
      ["a-tax-1", "税务修订", "/历史合同接管?takeoverId=tk-1&projectId=proj-1"],
      ["a-tax-2", "税务修订", "/合同工作台"],
      ["a-op-1", "项目经营汇总", "/项目经营?projectId=proj-2"],
      ["a-op-2", "项目经营汇总", "/项目经营"]
    ]);
  });

  it("avoids duplicate count query when actionCategory is all and skips findMany/joins when listFileDownloads summaryOnly is true", async () => {
    const recentCount = jest.fn()
      .mockResolvedValueOnce(100) // shared total / scopeTotal
      .mockResolvedValueOnce(10)  // login
      .mockResolvedValueOnce(40)  // approval
      .mockResolvedValueOnce(20)  // file
      .mockResolvedValueOnce(5);  // security
    const recentPrisma = {
      auditLog: {
        findMany: jest.fn().mockResolvedValue([]),
        count: recentCount
      },
      user: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const recentResult = await new AuditService(recentPrisma as never).listRecent(undefined, {
      page: 1,
      pageSize: 20,
      actionCategory: "all"
    });
    expect(recentCount).toHaveBeenCalledTimes(5);
    expect(recentResult.total).toBe(100);
    expect(recentResult.summary).toEqual({
      total: 100,
      login: 10,
      approval: 40,
      file: 20,
      security: 5
    });

    const downloadFindMany = jest.fn();
    const downloadUserFindMany = jest.fn();
    const downloadFileFindMany = jest.fn();
    const downloadCount = jest.fn()
      .mockResolvedValueOnce(32)
      .mockResolvedValueOnce(12)
      .mockResolvedValueOnce(20);
    const downloadPrisma = {
      auditLog: {
        findMany: downloadFindMany,
        count: downloadCount
      },
      user: { findMany: downloadUserFindMany },
      fileObject: { findMany: downloadFileFindMany }
    };

    const downloadResult = await new AuditService(downloadPrisma as never).listFileDownloads(undefined, {
      summaryOnly: true
    });
    expect(downloadFindMany).not.toHaveBeenCalled();
    expect(downloadUserFindMany).not.toHaveBeenCalled();
    expect(downloadFileFindMany).not.toHaveBeenCalled();
    expect(downloadCount).toHaveBeenCalledTimes(3);
    expect(downloadResult).toMatchObject({
      rows: [],
      total: 32,
      page: 1,
      pageSize: 0,
      summary: {
        total: 32,
        ticket: 12,
        downloaded: 20,
        missingReason: 0
      }
    });
  });

  it("applies server-side sorting across all matched rows for listRecent and listFileDownloads", async () => {
    const dbFindMany = jest.fn().mockResolvedValue([]);
    const dbService = new AuditService({
      auditLog: { findMany: dbFindMany },
      user: { findMany: jest.fn().mockResolvedValue([]) }
    } as never);

    await dbService.listRecent(undefined, { page: 2, pageSize: 20, sortBy: "occurredAt", sortOrder: "asc" });
    expect(dbFindMany).toHaveBeenLastCalledWith({
      take: 20,
      skip: 20,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    });

    await dbService.listRecent(undefined, { page: 1, pageSize: 20, sortBy: "action", sortOrder: "asc" });
    expect(dbFindMany).toHaveBeenLastCalledWith({
      take: 20,
      orderBy: [{ action: "asc" }, { createdAt: "desc" }, { id: "desc" }]
    });

    await dbService.listRecent(undefined, { page: 1, pageSize: 20, sortBy: "businessType", sortOrder: "desc" });
    expect(dbFindMany).toHaveBeenLastCalledWith({
      take: 20,
      orderBy: [{ businessType: "desc" }, { createdAt: "desc" }, { id: "desc" }]
    });

    // Actor sorting across full dataset before pagination slice
    const actorLogs = [
      { id: "a1", actorUserId: "u-z", action: "auth.login", businessType: null, businessId: null, ipAddress: null, metadata: null, createdAt: new Date("2026-07-03T08:00:00.000Z") },
      { id: "a2", actorUserId: "u-a", action: "auth.login", businessType: null, businessId: null, ipAddress: null, metadata: null, createdAt: new Date("2026-07-02T08:00:00.000Z") },
      { id: "a3", actorUserId: "u-b", action: "auth.login", businessType: null, businessId: null, ipAddress: null, metadata: null, createdAt: new Date("2026-07-01T08:00:00.000Z") }
    ];
    const actorService = new AuditService({
      auditLog: { findMany: jest.fn().mockResolvedValue(actorLogs) },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u-z", name: "赵六" },
          { id: "u-a", name: "安一" },
          { id: "u-b", name: "陈二" }
        ])
      }
    } as never);
    const actorPage1 = await actorService.listRecent(undefined, { page: 1, pageSize: 2, sortBy: "actor", sortOrder: "asc" });
    expect(actorPage1.rows.map((row) => row.actor)).toEqual(["安一", "陈二"]);
    expect(actorPage1.total).toBe(3);
    const actorPage2 = await actorService.listRecent(undefined, { page: 2, pageSize: 2, sortBy: "actor", sortOrder: "asc" });
    expect(actorPage2.rows.map((row) => row.actor)).toEqual(["赵六"]);

    // File download fileName sorting across full dataset before pagination slice
    const downloadLogs = [
      { id: "d1", actorUserId: "u-1", action: "file.download", businessType: "file_object", businessId: "f-1", ipAddress: null, metadata: { originalName: "Z-竣工图.pdf" }, createdAt: new Date("2026-07-03T08:00:00.000Z") },
      { id: "d2", actorUserId: "u-1", action: "file.download", businessType: "file_object", businessId: "f-2", ipAddress: null, metadata: { originalName: "A-合同正文.pdf" }, createdAt: new Date("2026-07-02T08:00:00.000Z") },
      { id: "d3", actorUserId: "u-1", action: "file.download", businessType: "file_object", businessId: "f-3", ipAddress: null, metadata: { originalName: "M-结算书.pdf" }, createdAt: new Date("2026-07-01T08:00:00.000Z") }
    ];
    const downloadService = new AuditService({
      auditLog: { findMany: jest.fn().mockResolvedValue(downloadLogs) },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "u-1", name: "张三" }]) },
      fileObject: { findMany: jest.fn().mockResolvedValue([]) }
    } as never);
    const dlPage1 = await downloadService.listFileDownloads(undefined, { page: 1, pageSize: 2, sortBy: "fileName", sortOrder: "asc" });
    expect(dlPage1.rows.map((row) => row.fileName)).toEqual(["A-合同正文.pdf", "M-结算书.pdf"]);
    const dlPage2 = await downloadService.listFileDownloads(undefined, { page: 2, pageSize: 2, sortBy: "fileName", sortOrder: "asc" });
    expect(dlPage2.rows.map((row) => row.fileName)).toEqual(["Z-竣工图.pdf"]);
  });

  it("translates approval.remind.sms and approval.remind.in_app to plain Chinese audit labels", async () => {
    const service = new AuditService({
      auditLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "remind-sms-1",
            actorUserId: "user-1",
            action: "approval.remind.sms",
            businessType: "approval_instance",
            businessId: "flow-1",
            ipAddress: null,
            metadata: { channel: "sms" },
            createdAt: new Date("2026-12-28T08:00:00.000Z")
          },
          {
            id: "remind-inapp-1",
            actorUserId: "user-1",
            action: "approval.remind.in_app",
            businessType: "approval_instance",
            businessId: "flow-1",
            ipAddress: null,
            metadata: { channel: "in_app" },
            createdAt: new Date("2026-12-28T07:59:00.000Z")
          }
        ])
      },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "user-1", name: "经办人" }]) }
    } as never);
    const result = await service.listRecent();
    expect(result.rows.map((row) => row.action)).toEqual(["发送短信催办", "发送站内催办"]);
  });

  it("P2-5: maps non-.approval. return_to_previous actions to plain Chinese labels and includes them in approval category", () => {
    const cases: Array<[string, string]> = [
      ["payment_plan.return_to_previous", "退回项目资金计划至上一环节"],
      ["general_procurement.return_to_previous", "退回综合采购申请至上一环节"],
      ["company_transfer.return_to_previous", "退回公司互转申请至上一环节"],
      ["contract.work_completion.return_to_previous", "退回合同完工确认至上一环节"]
    ];
    for (const [action, expectedLabel] of cases) {
      expect(resolveAuditActionLabel(action)).toBe(expectedLabel);
      expect(matchesAuditActionCategory(action, "approval")).toBe(true);
    }
    // Generic fallback verb also handles future *.return_to_previous actions cleanly
    expect(resolveAuditActionLabel("project_expense.return_to_previous")).toBe("项目支出退回上一环节");
    expect(matchesAuditActionCategory("project_expense.return_to_previous", "approval")).toBe(true);
  });
});
