import * as ExcelJS from "exceljs";
import { BadRequestException } from "@nestjs/common";
import { Readable } from "node:stream";
import { CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS } from "@jiangkong/shared-domain";
import { REQUIRED_POSITIONS_KEY } from "../auth/decorators/require-positions.decorator";
import { ContractRelationshipLedgerController } from "./contract-relationship-ledger.controller";
import { ContractRelationshipLedgerQueryDto } from "./dto/contract-relationship-ledger.dto";
import { createApiValidationPipe } from "../validation/api-validation";

describe("ContractRelationshipLedgerController full-scope contract ledger export (#629)", () => {
  it("exports filtered full-scope contracts with category, sourceMode, 无固定总价 wording, and records audit log", async () => {
    const ledger = {
      list: jest.fn().mockResolvedValue({
        readAt: "2026-12-09T10:00:00.000Z",
        asOf: "2026-12-09",
        notice: "分口径汇总说明：对上、业主与下游分别列示，不相加。",
        totals: [],
        rows: [
          {
            id: "c-inside",
            projectId: "p-1",
            projectName: "星光大厦总包工程",
            section: "contracts",
            relationship: "inside",
            relationshipLabel: "表内（我方签约）",
            sourceMode: "approved_new_contract",
            reference: "HT-2026-001",
            name: "主体钢筋框架合同",
            signingParty: "宏达建工公司",
            counterparty: "钢材供应商",
            companyEntityId: "co-1",
            actualPayer: null,
            amountCents: null,
            amountLabel: "合同承诺",
            occurredAt: "2026-12-01T00:00:00.000Z",
            statusLabel: "已确认",
            accountingEffect: "仅合同承诺；结算后确认成本",
            detailPath: "/合同管理/c-inside"
          },
          {
            id: "c-owner",
            projectId: "p-1",
            projectName: "星光大厦总包工程",
            section: "contracts",
            relationship: "owner",
            relationshipLabel: "业主合同",
            sourceMode: "post_sign_record",
            reference: "YZ-2026-001",
            name: "总包主合同",
            signingParty: "建设开发有限公司",
            counterparty: "联合施工企业",
            companyEntityId: null,
            actualPayer: null,
            amountCents: "500000000",
            amountLabel: "合同承诺",
            occurredAt: "2026-11-15T00:00:00.000Z",
            statusLabel: "已确认",
            accountingEffect: "业主合同依据；结算确认项目收入",
            detailPath: "/合同工作台/已签补录?type=owner&projectId=p-1"
          }
        ]
      })
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const prisma = {};
    const preflight = {};
    const controller = new ContractRelationshipLedgerController(
      ledger as never,
      audit as never,
      prisma as never,
      preflight as never
    );

    const headers: Record<string, string> = {};
    const file = await controller.export(
      { id: "u-contract-staff" } as never,
      {
        section: "contracts",
        sourceMode: "approved_new_contract",
        keyword: "钢筋"
      },
      { set: (h) => Object.assign(headers, h) }
    );

    expect(ledger.list).toHaveBeenCalledWith(
      "u-contract-staff",
      {
        section: "contracts",
        sourceMode: "approved_new_contract",
        keyword: "钢筋"
      },
      { requireExportRole: true }
    );
    expect(audit.record).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        actorUserId: "u-contract-staff",
        action: "contract.relationship_ledger.export",
        metadata: expect.objectContaining({
          section: "contracts",
          sourceMode: "approved_new_contract",
          keyword: "钢筋",
          rows: 2
        })
      })
    );
    expect(headers["Content-Disposition"]).toContain(encodeURIComponent("全口径合同总台账.xlsx"));

    const chunks: Buffer[] = [];
    for await (const chunk of file.getStream()) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.read(Readable.from([Buffer.concat(chunks)]));
    const sheet = workbook.getWorksheet("全口径合同总台账")!;
    expect(sheet).toBeDefined();
    const headerRow = sheet.getRow(1).values as Array<string | undefined>;
    expect(headerRow).toContain("合同分类");
    expect(headerRow).toContain("入账来源");
    expect(headerRow).toContain("合同/业务名称");
    expect(headerRow).toContain("有效金额（元）");

    const sourceCol = headerRow.indexOf("入账来源");
    const amountCol = headerRow.indexOf("有效金额（元）");
    expect(sheet.getRow(2).getCell(sourceCol).value).toBe("新签送审");
    expect(sheet.getRow(2).getCell(amountCol).value).toBe("无固定总价");
    expect(sheet.getRow(3).getCell(sourceCol).value).toBe("已签补录");
    expect(sheet.getRow(3).getCell(amountCol).value).toBe(5000000);
    expect(sheet.getRow(3).getCell(amountCol).numFmt).toBe("#,##0.00");
  });

  it("exports full-scope settlement ledger with settlement source labels and NO cross-relationship total row", async () => {
    const ledger = {
      list: jest.fn().mockResolvedValue({
        readAt: "2026-12-11T04:00:00.000Z",
        asOf: "2026-12-11",
        notice: "按完整授权范围分项汇总已确认事实。对上、业主与下游分别列示，不相加。",
        totals: [],
        rows: [
          {
            id: "s-open",
            projectId: "p-1",
            projectName: "星光大厦总包工程",
            section: "settlements",
            relationship: "inside",
            relationshipLabel: "表内（我方签约）",
            sourceMode: "legacy_takeover",
            reference: "HT-2026-001 · 历史期初",
            name: "主体钢筋框架合同",
            signingParty: "宏达建工公司",
            counterparty: "钢材供应商",
            companyEntityId: "co-1",
            actualPayer: null,
            amountCents: "12000000",
            amountLabel: "确认结算",
            occurredAt: "2026-12-01T00:00:00.000Z",
            statusLabel: "历史期初已确认",
            accountingEffect: "历史接管期初已确认结算；付款不再次计成本",
            detailPath: "/历史合同接管?projectId=p-1&takeoverId=tk-1"
          },
          {
            id: "s-owner",
            projectId: "p-1",
            projectName: "星光大厦总包工程",
            section: "settlements",
            relationship: "owner",
            relationshipLabel: "业主合同",
            sourceMode: "post_sign_record",
            reference: "第1期业主计量",
            name: "第1期业主计量",
            signingParty: "建设开发有限公司",
            counterparty: "联合施工企业",
            companyEntityId: null,
            actualPayer: null,
            amountCents: "90000000",
            amountLabel: "确认结算",
            occurredAt: "2026-12-02T00:00:00.000Z",
            statusLabel: "已确认",
            accountingEffect: "业主确认结算形成项目收入",
            detailPath: "/合同工作台/已签补录?type=owner&projectId=p-1"
          }
        ]
      })
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const controller = new ContractRelationshipLedgerController(
      ledger as never,
      audit as never,
      {} as never,
      {} as never
    );

    const headers: Record<string, string> = {};
    const file = await controller.export(
      { id: "u-director" } as never,
      { section: "settlements" },
      { set: (h) => Object.assign(headers, h) }
    );
    expect(headers["Content-Disposition"]).toContain(encodeURIComponent("全口径结算台账.xlsx"));

    const chunks: Buffer[] = [];
    for await (const chunk of file.getStream()) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.read(Readable.from([Buffer.concat(chunks)]));
    const sheet = workbook.getWorksheet("全口径结算台账")!;
    expect(sheet).toBeDefined();
    // 仅 1 行表头 + 2 行数据，绝无跨关系合计行！
    expect(sheet.rowCount).toBe(3);
    const headerRow = sheet.getRow(1).values as Array<string | undefined>;
    const sourceCol = headerRow.indexOf("入账来源");
    expect(sheet.getRow(2).getCell(sourceCol).value).toBe("历史接管期初");
    expect(sheet.getRow(3).getCell(sourceCol).value).toBe("业主结算");
  });

  it("notifies DownloadAnomalyMonitorService and records exportedRows on export, and validates query DTO", async () => {
    const ledger = {
      list: jest.fn().mockResolvedValue({
        readAt: "2026-12-09T10:00:00.000Z",
        asOf: "2026-12-09",
        notice: "",
        totals: [],
        rows: [
          {
            id: "c-1",
            projectId: "p-1",
            projectName: "测试项目",
            section: "contracts",
            relationship: "inside",
            relationshipLabel: "表内",
            sourceMode: "approved_new_contract",
            reference: "HT-1",
            name: "合同",
            signingParty: "甲方",
            counterparty: "乙方",
            companyEntityId: null,
            actualPayer: null,
            amountCents: "10000",
            amountLabel: "合同承诺",
            occurredAt: "2026-12-01T00:00:00.000Z",
            statusLabel: "已确认",
            accountingEffect: "",
            detailPath: "/"
          }
        ]
      })
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const downloadAnomalyMonitor = {
      recordDownloadAndInspect: jest.fn().mockResolvedValue({
        alerted: false,
        suppressedByCooldown: false,
        windowFileCount: 1,
        windowTotalBytes: 4096,
        channelsNotified: []
      })
    };
    const controller = new ContractRelationshipLedgerController(
      ledger as never,
      audit as never,
      {} as never,
      {} as never,
      downloadAnomalyMonitor as never
    );

    const file = await controller.export(
      { id: "u-director", name: "合同主管" } as never,
      { section: "contracts" },
      { set: jest.fn() }
    );
    for await (const chunk of file.getStream()) {
      void chunk;
    }

    expect(audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "contract.relationship_ledger.export",
        metadata: expect.objectContaining({ rows: 1, exportedRows: 1 })
      })
    );
    expect(downloadAnomalyMonitor.recordDownloadAndInspect).toHaveBeenCalledWith({
      actorUserId: "u-director",
      actorName: "合同主管",
      fileCount: 1,
      totalBytes: 4096,
      source: "ledger_export",
      targetLabel: "全口径合同总台账（1 行）"
    });

    const pipe = createApiValidationPipe();
    await expect(
      pipe.transform(
        { section: "contracts", relationship: "inside", sourceMode: "approved_new_contract", keyword: "钢筋" },
        { type: "query", metatype: ContractRelationshipLedgerQueryDto }
      )
    ).resolves.toMatchObject({ section: "contracts", relationship: "inside" });

    await expect(
      pipe.transform({ section: "bogus" }, { type: "query", metatype: ContractRelationshipLedgerQueryDto })
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      pipe.transform({ unexpected: "1" }, { type: "query", metatype: ContractRelationshipLedgerQueryDto })
    ).rejects.toBeInstanceOf(BadRequestException);

    // B21: /contract-relationship-ledger/export 必须受导出岗位集约束，不能放行全部读岗位。
    expect(
      Reflect.getMetadata(REQUIRED_POSITIONS_KEY, ContractRelationshipLedgerController.prototype.export)
    ).toEqual(CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS);
  });
});
