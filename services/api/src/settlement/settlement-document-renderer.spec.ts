import { BadRequestException } from "@nestjs/common";
import * as ExcelJS from "exceljs";
import { inflateSync } from "node:zlib";
import { PDFDocument as PdfLibDocument } from "pdf-lib";
import sharpModule = require("sharp");
import { pdfPublicTextItems } from "../approval/approval-pdf-text.test-support";
import { sharedChromiumPool } from "../pdf/shared-chromium.service";
import {
  renderSettlementArchivePdf,
  renderSettlementDraftExcel,
  settlementStatusLabel,
  settlementDocumentRows,
  settlementPdfPagePlan,
  settlementSignatureRoleSlots,
  settlementSignatureBoardPageIndexes,
  type SettlementDocumentInput
} from "./settlement-document-renderer";

const sharp = sharpModule as unknown as typeof import("sharp").default;

const baseInput: SettlementDocumentInput = {
  settlementId: "settlement-1",
  settlementCode: "JS-2026-019",
  periodLabel: "2026-06",
  status: "approval_pending",
  projectName: "总部综合楼",
  contractCode: "HT-2026-009",
  contractName: "幕墙分包合同",
  counterparty: "上海示例劳务有限公司",
  companyEntityName: "建工智管工程有限公司",
  amountCents: 1_000_000n,
  invoiceType: "增值税专用发票",
  taxMode: "单一税率",
  defaultTaxRatePercent: "13",
  taxFactRevision: 3,
  payableAmountCents: 800_000n,
  previousEffectiveSettlementCents: 300_000n,
  isFinal: false,
  generatedAt: new Date("2026-07-03T00:00:00.000Z"),
  documentRevision: 4,
  contractTypeKey: "material_purchase",
  fieldReviewerRoleKey: "material_staff",
  lines: [
    {
      sourceType: "contract_bill_row",
      name: "钢筋材料",
      specification: "HRB400 / Φ20",
      unit: "吨",
      quantity: "1.23",
      taxInclusiveUnitPrice: "4.56",
      taxExclusiveUnitPrice: "4.04",
      taxRatePercent: "13",
      taxInclusiveAmountCents: 561n,
      taxExclusiveAmountCents: 496n,
      taxAmountCents: 65n,
      remark: "本期完成"
    },
    {
      sourceType: "manual_adjustment",
      name: "现场扣款",
      unit: null,
      quantity: null,
      taxInclusiveUnitPrice: null,
      taxExclusiveUnitPrice: null,
      taxRatePercent: null,
      taxInclusiveAmountCents: -100n,
      taxExclusiveAmountCents: null,
      taxAmountCents: null,
      remark: "现场确认"
    }
  ],
  approvalRows: [
    {
      nodeName: "合同部主管 + 预算部主管",
      roleName: "合同部主管、预算部主管",
      approverName: "张三",
      comment: "同意",
      approvedAt: new Date("2026-07-03T09:00:00.000Z")
    }
  ]
};

describe("settlement document renderer", () => {
  afterAll(async () => {
    await sharedChromiumPool.close();
  });

  it("preserves very long settlement text across pages and uses the lower content area on earlier pages", async () => {
    const remark = "逐项核对施工范围、数量及计价依据。".repeat(300);
    const input = { ...baseInput, lines: [{ ...baseInput.lines[0], remark }] };
    const pages = settlementPdfPagePlan(input);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.flatMap(page => page.renderedRows).map(row => row.cells[11]).join("")).toBe(remark);
    expect(pages.filter(page => page.signatureRoleLabels.length)).toEqual([pages.at(-1)]);
    const renderedBuffer = await renderSettlementArchivePdf(input);
    expect((await PdfLibDocument.load(renderedBuffer)).getPageCount()).toBe(pages.length);
    // Verify EVERY single character of the 5,100-char remark in column 12 (x >= 674pt) survives Chromium rendering with zero clipping
    const remarkColumnText = pdfPublicTextItems(renderedBuffer)
      .filter(
        (item) =>
          item.x >= 674 &&
          item.y < 430 &&
          (item.page < pages.length ? item.y > 46 : item.y > 186) &&
          item.text !== "备注"
      )
      .map((item) => item.text)
      .join("")
      .replace(/\s+/gu, "");
    expect(remarkColumnText).toBe(remark);
    const many = settlementPdfPagePlan({ ...baseInput, lines: Array.from({ length: 35 }, () => baseInput.lines[0]) });
    expect(many).toHaveLength(3);
    expect(many[0].renderedRows.length).toBeGreaterThan(9);
  });
  it.each([
    ["approved_pending_archive", "已批待归档"],
    ["archive_pending", "待归档确认"],
    ["pending_archive_confirm", "待归档确认"],
    ["partially_paid", "部分已付款"],
    ["paid", "已付款"]
  ])("maps settlement status %s to Chinese business text", (status, label) => {
    expect(settlementStatusLabel(status)).toBe(label);
  });

  it("renders a Chinese draft Excel settlement sheet without technical status or revision text", async () => {
    const buffer = await renderSettlementDraftExcel(baseInput);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
    expectNoTechnicalExportText(JSON.stringify(workbook.model));

    const sheet = workbook.getWorksheet("结算单");
    expect(sheet).toBeDefined();
    expect(sheet?.pageSetup.orientation).toBe("landscape");
    expect(sheet?.pageSetup.paperSize).toBe(9);
    expect(sheet?.pageSetup.printTitlesRow).toBe("1:9");
    expect(sheet?.headerFooter.oddHeader).toContain("草稿");
    expect(sheet?.headerFooter.oddHeader).not.toContain("DRAFT");
    expect(sheet?.getCell("A1").value).toBe("工程结算单");
    expect(sheet?.getCell("A2").value).toBe("草稿");
    expect(sheet?.getRow(6).getCell(2).value).toBe("审批中");
    expect(sheet?.getRow(7).getCell(9).value).toBe("已核对");
    expect(sheet?.getRow(9).values).toEqual([
      undefined,
      "序号",
      "来源",
      "名称",
      "单位",
      "数量",
      "含税单价",
      "不含税单价",
      "税率",
      "含税金额",
      "不含税金额",
      "税额",
      "备注"
    ]);
    expect(sheet?.getRow(10).values).toEqual([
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
    expect(sheet?.getRow(11).values).toEqual([
      undefined,
      2,
      "人工调整",
      "现场扣款",
      "-",
      "-",
      "-",
      "-",
      "-",
      "-1.00",
      "-",
      "-",
      "人工调整，不适用合同单价税额拆分；现场确认"
    ]);
  });

  it("uses the snapshotted final cumulative amount while keeping the current amount as the period delta", () => {
    const rows = settlementDocumentRows({
      ...baseInput,
      isFinal: true,
      amountCents: 300_000n,
      previousEffectiveSettlementCents: 900_000n,
      finalCumulativeAmountCents: 1_200_000n
    });

    expect(rows).toEqual([
      {
        source: "最终结算",
        previousCumulativeCents: 900_000n,
        currentSettlementCents: 300_000n,
        afterCumulativeCents: 1_200_000n,
        payableAmountCents: 800_000n,
        remark: "最终审定累计结算总额 - 前序已生效累计结算金额"
      }
    ]);
  });

  it("blocks technical or unknown tax enums before generating settlement artifacts", async () => {
    const input = {
      ...baseInput,
      invoiceType: "vat_special",
      taxMode: "single_rate"
    };
    await expect(renderSettlementDraftExcel({
      ...input,
      invoiceType: "invoice_type_internal",
      taxMode: "tax_mode_internal"
    })).rejects.toThrow("结算单发票或税率信息不完整，暂无法生成文件");
    await expect(renderSettlementArchivePdf({
      ...input,
      invoiceType: "invoice_type_internal",
      taxMode: "tax_mode_internal"
    })).rejects.toThrow("结算单发票或税率信息不完整，暂无法生成文件");
  });

  it("renders Excel and PDF cleanly for no-invoice (none/无票) and multi-rate (多税率/特殊多税率) settlements", async () => {
    for (const variant of [
      { invoiceType: "none", taxMode: "multiple_rate" },
      { invoiceType: "无票", taxMode: "多税率" },
      { invoiceType: "增值税普通发票", taxMode: "特殊多税率" }
    ]) {
      const excel = await renderSettlementDraftExcel({ ...baseInput, ...variant });
      const pdf = await renderSettlementArchivePdf({ ...baseInput, ...variant });
      expect(excel.length).toBeGreaterThan(0);
      expect(pdf.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    }
  });

  it("renders a formal settlement PDF with explicit A4 landscape MediaBox, CropBox and zero rotation", async () => {
    const buffer = await renderSettlementArchivePdf(baseInput);
    const pdf = await PdfLibDocument.load(buffer);
    const [page] = pdf.getPages();
    const { width, height } = page.getSize();
    const mediaBox = page.getMediaBox();
    const cropBox = page.getCropBox();

    expect(buffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    expectNoTechnicalExportText(pdfContentStreams(pdf));
    expect(pdf.getPageCount()).toBe(1);
    expect(width).toBeGreaterThan(height);
    expect(Math.round(width)).toBe(842);
    expect(Math.round(height)).toBe(595);
    expect(mediaBox).toEqual(cropBox);
    expect(page.getRotation().angle).toBe(0);
    expect(pdfContentStreams(pdf)).not.toContain("DRAFT");
    expect(pdfContentStreams(pdf)).not.toContain("revision");
  });

  it("plans the exact repeated 12-column header and material/mechanical signature row", () => {
    const [page] = settlementPdfPagePlan(baseInput);

    expect(page).toMatchObject({
      pageNumber: 1,
      pageCount: 1,
      settlementCode: "JS-2026-019",
      revisionLabel: "结算单",
      pageMarker: "第 1/1 页"
    });
    expect(page?.tableHeaders).toEqual([
      "序号",
      "名称",
      "规格型号",
      "单位",
      "数量",
      "不含税单价",
      "含税单价",
      "税率",
      "不含税金额",
      "税额",
      "含税金额",
      "备注"
    ]);
    expect(page?.signatureRoleLabels).toEqual([
      "乙方",
      "编制人",
      "物资员",
      "物资部主管",
      "合同部主管",
      "项目经理",
      "财务主管"
    ]);
  });

  it("keeps the nine-row boundary on one page and repeats the frozen structure after the boundary", async () => {
    const line = baseInput.lines[0]!;
    const boundaryInput = {
      ...baseInput,
      lines: Array.from({ length: 9 }, (_, index) => ({ ...line, name: `清单项${index + 1}` }))
    };
    expect(settlementPdfPagePlan(boundaryInput)).toHaveLength(1);

    const multiPageInput = {
      ...boundaryInput,
      lines: [...boundaryInput.lines, { ...line, name: "清单项10" }]
    };
    const plan = settlementPdfPagePlan(multiPageInput);
    expect(plan.map((page) => page.pageMarker)).toEqual(["第 1/2 页", "第 2/2 页"]);
    expect(plan.every((page) => page.tableHeaders.length === 12)).toBe(true);
    expect(plan.map((page) => page.signatureRoleLabels.length)).toEqual([0, 7]);

    const pdf = await PdfLibDocument.load(await renderSettlementArchivePdf(multiPageInput));
    expect(pdf.getPageCount()).toBe(2);
    for (const page of pdf.getPages()) {
      expect(Math.round(page.getMediaBox().width)).toBe(842);
      expect(Math.round(page.getMediaBox().height)).toBe(595);
      expect(page.getCropBox()).toEqual(page.getMediaBox());
      expect(page.getRotation().angle).toBe(0);
    }
  });

  it.each([
    ["engineering_foreman", "施工员"],
    ["engineering_tech", "技术负责人"]
  ] as const)("uses the frozen labor/professional field role %s in the single seven-cell row", (fieldReviewerRoleKey, fieldLabel) => {
    const slots = settlementSignatureRoleSlots({
      ...baseInput,
      contractTypeKey: "professional_subcontract",
      fieldReviewerRoleKey
    });

    expect(slots.map((slot) => slot.label)).toEqual([
      "乙方",
      "编制人",
      fieldLabel,
      "项目技术总工",
      "合同部主管",
      "项目经理",
      "财务主管"
    ]);
  });

  it("maps signature board drawing to the buffered tail pages", () => {
    expect(settlementSignatureBoardPageIndexes(0, 5, 2)).toEqual([4]);
    expect(settlementSignatureBoardPageIndexes(2, 3, 5)).toEqual([4]);
  });

  it("embeds valid signature images, rejects corrupted signature images, and escapes HTML safely", async () => {
    const validPng = await sharp({
      create: { width: 40, height: 16, channels: 4, background: { r: 15, g: 23, b: 42, alpha: 1 } }
    })
      .png()
      .toBuffer();

    const okPdf = await renderSettlementArchivePdf({
      ...baseInput,
      projectName: "总部<综合楼>&工程",
      approvalRows: [
        {
          nodeName: "合同部主管",
          roleName: "合同部主管",
          roleKey: "contract_director",
          approverName: "张<主管>",
          comment: "同意",
          approvedAt: new Date("2026-07-03T09:00:00.000Z"),
          signatureImage: validPng
        }
      ]
    });
    const text = pdfPublicTextItems(okPdf).map((item) => item.text).join("\n");
    expect(text).toContain("材料采购过程结算单");
    expect(text).toContain("总部<综合楼>&工程");
    expect(text).toContain("钢筋材料");
    expect(text).toContain("合同部主管");

    await expect(
      renderSettlementArchivePdf({
        ...baseInput,
        approvalRows: [
          {
            nodeName: "合同部主管",
            roleName: "合同部主管",
            roleKey: "contract_director",
            approverName: "张三",
            comment: "同意",
            approvedAt: new Date("2026-07-03T09:00:00.000Z"),
            signatureImage: Buffer.from("corrupted-signature")
          }
        ]
      })
    ).rejects.toThrow(new BadRequestException("结算签名图片无法解码，不能生成正式结算单"));
  });
});

function expectNoTechnicalExportText(text: string) {
  for (const forbidden of [
    "DRAFT",
    "冻结版",
    "修订版",
    "文件版本",
    "R4",
    "文件 revision",
    "revisionNo",
    "后台金额(分)",
    "__系统清单项标识"
  ]) {
    expect(text).not.toContain(forbidden);
  }
}

function pdfContentStreams(pdf: PdfLibDocument) {
  return pdf.context
    .enumerateIndirectObjects()
    .flatMap(([, object]) => {
      const stream = object as { getContents?: () => Uint8Array };
      if (!stream.getContents) return [];

      const encoded = Buffer.from(stream.getContents());
      let decoded: Buffer;
      try {
        decoded = inflateSync(encoded);
      } catch {
        decoded = encoded;
      }

      const text = decoded.toString("latin1");
      return text.includes("/DeviceRGB cs") && (text.includes(" TJ") || text.includes(" Tj")) ? [text] : [];
    })
    .join("\n");
}
