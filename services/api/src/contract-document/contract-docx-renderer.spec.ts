import PizZip from "pizzip";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import {
  CONTRACT_BODY_TABLE_LAYOUT_VERSION,
  prepareContractBodyTableMargins
} from "./contract-body-document";
import { buildSyntheticZip } from "../file/bounded-xlsx.test-support";
import {
  formatChineseUppercaseMoney,
  formatChineseUppercaseBusinessAmount,
  formatMoneyCents,
  renderContractDocx
} from "./contract-docx-renderer";

function createDocx(documentXml: string): Buffer {
  const zip = new PizZip();
  zip.file(
    "[Content_Types].xml",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      "</Types>"
  );
  zip.folder("_rels")?.file(
    ".rels",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      "</Relationships>"
  );
  zip.folder("word")?.file(
    "document.xml",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      `<w:body>${documentXml}<w:sectPr/></w:body>` +
      "</w:document>"
  );
  return zip.generate({ type: "nodebuffer" });
}

function paragraph(text: string): string {
  return `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

function table(rows: string[][]): string {
  return `<w:tbl>${rows
    .map(
      (row) =>
        `<w:tr>${row
          .map((cell) => `<w:tc><w:p><w:r><w:t xml:space="preserve">${cell}</w:t></w:r></w:p></w:tc>`)
          .join("")}</w:tr>`
    )
    .join("")}</w:tbl>`;
}

function renderedDocumentXml(buffer: Buffer): string {
  return new PizZip(buffer).file("word/document.xml")?.asText() ?? "";
}

function countOccurrences(text: string, value: string): number {
  return text.split(value).length - 1;
}

function requiredValues(values: Record<string, unknown> = {}) {
  return {
    "contract.name": "钢材采购合同",
    "contract.temporaryCode": "草稿-20260624-12345678",
    "document.watermark": "草稿",
    ...values
  };
}

const nodeRequire = createRequire(__filename);

function xmldomVersionUsedByDocxtemplater(): string {
  const docxtemplaterEntry = nodeRequire.resolve("docxtemplater");
  const xmldomEntry = nodeRequire.resolve("@xmldom/xmldom", {
    paths: [dirname(docxtemplaterEntry)]
  });
  return (nodeRequire(join(dirname(xmldomEntry), "..", "package.json")) as {
    version: string;
  }).version;
}

describe("contract DOCX renderer", () => {
  it("runs the patched XML parser through the real Docxtemplater renderer", () => {
    expect(xmldomVersionUsedByDocxtemplater()).toBe("0.9.12");

    const result = renderContractDocx(
      createDocx(paragraph("{contract.name}|{document.watermark}")),
      { values: requiredValues() }
    );

    expect(renderedDocumentXml(result)).toContain("钢材采购合同");
  });

  it("renders contract, field, clause, and party placeholders", () => {
    const template = createDocx(
      paragraph(
        "{contract.name}|{contract.temporaryCode}|{contract.code}|{party.party_b.name}|{field.deliveryLocation}|{clause.payment.text}|{document.generatedAt}"
      )
    );

    const result = renderContractDocx(template, {
      values: requiredValues({
        "contract.code": "",
        "party.party_b.name": "云南示例供应商有限公司",
        "field.deliveryLocation": "项目现场",
        "clause.payment.text": "结算单生效后方可付款。",
        "document.generatedAt": "2026-06-24 16:00:00"
      })
    });

    const xml = renderedDocumentXml(result);
    expect(xml).toContain("钢材采购合同");
    expect(xml).toContain("草稿-20260624-12345678");
    expect(xml).toContain("云南示例供应商有限公司");
    expect(xml).toContain("项目现场");
    expect(xml).toContain("结算单生效后方可付款。");
    expect(xml).toContain("2026-06-24 16:00:00");
  });

  it("renders bill rows through a docxtemplater loop", () => {
    const template = createDocx(
      [
        paragraph("{#bill.materials}"),
        paragraph("{itemName}|{specification}|{unit}|{quantity}|{unitPrice}|{taxRatePercent}"),
        paragraph("{/bill.materials}")
      ].join("")
    );

    const result = renderContractDocx(template, {
      values: requiredValues({
        "bill.materials": [
          {
            itemName: "螺纹钢",
            specification: "HRB400E Φ20",
            unit: "吨",
            quantity: "10.000",
            unitPrice: "3,500.00",
            taxRatePercent: "13%"
          },
          {
            itemName: "盘螺",
            specification: "HRB400E Φ8",
            unit: "吨",
            quantity: "2.000",
            unitPrice: "3,600.00",
            taxRatePercent: "13%"
          }
        ]
      })
    });

    const xml = renderedDocumentXml(result);
    expect(xml).toContain("螺纹钢");
    expect(xml).toContain("HRB400E Φ20");
    expect(xml).toContain("盘螺");
    expect(xml).toContain("HRB400E Φ8");
    expect(xml).not.toContain("bill.materials");
  });

  it("renders Chinese business placeholders so Word templates do not expose internal keys", () => {
    const template = createDocx(
      [
        paragraph("{合同名称}|{草稿编号}|{甲方名称}|{乙方名称}|{交货地点}|{付款条款}"),
        paragraph("{#材料清单}"),
        paragraph(
          "{名称}|{规格型号}|{数量}|{单价}|{含税单价}|{不含税单价}|{税率}|{含税金额}|{不含税金额}|{税额}"
        ),
        paragraph("{/材料清单}")
      ].join("")
    );

    const result = renderContractDocx(template, {
      values: requiredValues({
        "party.owner.name": "云南建工示例公司",
        "party.counterparty.name": "云南示例供应商有限公司",
        "field.deliveryLocation": "项目现场",
        "clause.payment.text": "结算单生效后方可付款。",
        "bill.materials": [
          {
            itemName: "钢筋",
            specification: "HRB400E",
            quantity: "10.000",
            unitPrice: "100.00",
            taxInclusiveUnitPrice: "100.00",
            taxExclusiveUnitPrice: "88.50",
            taxRatePercent: "13%",
            taxInclusiveAmount: "1000.00",
            taxExclusiveAmount: "884.96",
            taxAmount: "115.04"
          }
        ]
      })
    });

    const xml = renderedDocumentXml(result);
    expect(xml).toContain("钢材采购合同");
    expect(xml).toContain("云南建工示例公司");
    expect(xml).toContain("云南示例供应商有限公司");
    expect(xml).toContain("项目现场");
    expect(xml).toContain("钢筋");
    expect(xml).toContain("88.50");
    expect(xml).toContain("884.96");
    expect(xml).toContain("115.04");
    expect(xml).not.toContain("field.deliveryLocation");
    expect(xml).not.toContain("bill.materials");
  });

  it("merges repeated bill tables after rendering a table-level loop", () => {
    const template = createDocx(
      [
        paragraph("{#bill.materials}"),
        table([
          ["序号", "货物名称", "规格型号", "计量单位", "数量", "含税单价", "税率(%)", "价税合计"],
          ["", "{itemName}", "{specification}", "{unit}", "{quantity}", "{unitPrice}", "{taxRatePercent}", "{taxInclusiveAmount}"]
        ]),
        paragraph("{/bill.materials}")
      ].join("")
    );

    const result = renderContractDocx(template, {
      values: requiredValues({
        "bill.materials": [
          {
            itemName: "钢筋",
            specification: "HRB400E 直径18",
            unit: "吨",
            quantity: "10.000",
            unitPrice: "10000.00",
            taxRatePercent: "13",
            taxInclusiveAmount: "100000.00"
          },
          {
            itemName: "水泥",
            specification: "P.O 42.5",
            unit: "吨",
            quantity: "20.000",
            unitPrice: "480.00",
            taxRatePercent: "13",
            taxInclusiveAmount: "9600.00"
          }
        ]
      })
    });

    const xml = renderedDocumentXml(result);
    expect(countOccurrences(xml, "货物名称")).toBe(1);
    expect(xml).toContain("钢筋");
    expect(xml).toContain("水泥");
  });

  it("uses formatted money and uppercase money values", () => {
    const amountCents = 100_000_000n;
    const template = createDocx(
      paragraph("{contract.amount}|{contract.amountUppercase}")
    );

    const result = renderContractDocx(template, {
      values: requiredValues({
        "contract.amount": formatMoneyCents(amountCents),
        "contract.amountUppercase": formatChineseUppercaseMoney(amountCents)
      })
    });

    const xml = renderedDocumentXml(result);
    expect(xml).toContain("1,000,000.00");
    expect(xml).toContain("人民币壹佰万元整");
  });

  it("fails on an unresolved required placeholder", () => {
    const template = createDocx(
      paragraph("{contract.name}|{field.deliveryLocation}|{document.watermark}")
    );

    expect(() =>
      renderContractDocx(
        template,
        {
          values: requiredValues()
        },
        ["field.deliveryLocation"]
      )
    ).toThrow("合同文档缺少必填内容，请补充后重试");
  });

  it.each([
    ["contract.name", "   "],
    ["document.watermark", "\t\n"]
  ])("rejects blank required string value for %s", (key, value) => {
    const template = createDocx(paragraph("{contract.name}|{document.watermark}"));

    expect(() =>
      renderContractDocx(template, {
        values: requiredValues({ [key]: value })
      })
    ).toThrow("合同文档缺少必填内容，请补充后重试");
  });

  it("allows unresolved optional placeholders to render as empty strings", () => {
    const template = createDocx(paragraph("编号：{contract.code}。"));
    const result = renderContractDocx(template, {
      values: requiredValues()
    });

    expect(renderedDocumentXml(result)).toContain("编号：。");
  });

  it.each(["草稿", "磋商稿"])(
    "adds the requested %s watermark value",
    (watermark) => {
      const template = createDocx(paragraph("{document.watermark}"));
      const result = renderContractDocx(template, {
        values: requiredValues({ "document.watermark": watermark })
      });

      expect(renderedDocumentXml(result)).toContain(watermark);
    }
  );

  it("renders no watermark when the blank-watermark policy is enabled for outgoing files", () => {
    const template = createDocx(paragraph("{contract.name}|{document.watermark}"));

    const result = renderContractDocx(
      template,
      { values: requiredValues({ "document.watermark": "" }) },
      [],
      { allowBlankWatermark: true }
    );

    expect(renderedDocumentXml(result)).toContain("钢材采购合同");
    expect(renderedDocumentXml(result)).not.toContain("草稿");
  });

  it("rejects invalid DOCX input with a clear error", () => {
    expect(() =>
      renderContractDocx(Buffer.from("not a docx"), {
        values: requiredValues()
      })
    ).toThrow("合同 DOCX 模板格式不正确");
  });

  it("rejects forged ZIP uncompressedSize bombs before opening PizZip in renderContractDocx and prepareContractBodyTableMargins", () => {
    const forgedBomb = buildSyntheticZip([
      {
        name: "word/document.xml",
        content: Buffer.from(
          `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${"a".repeat(250_000)}</w:t></w:r></w:p></w:body></w:document>`,
          "utf8"
        ),
        declaredUncompressedBytes: 16
      }
    ]);
    expect(() =>
      renderContractDocx(forgedBomb, { values: requiredValues() })
    ).toThrow("合同 DOCX 模板格式不正确");
    expect(() =>
      prepareContractBodyTableMargins(forgedBomb, CONTRACT_BODY_TABLE_LAYOUT_VERSION)
    ).toThrow("合同模板的表格边距设置暂不支持");
  });
});

describe("contract money formatting", () => {
  it.each([
    [0n, "人民币零元整"],
    [100n, "人民币壹元整"],
    [105n, "人民币壹元零伍分"],
    [1010n, "人民币壹拾元壹角"],
    [100_100n, "人民币壹仟零壹元整"],
    [100_010_000n, "人民币壹佰万零壹佰元整"],
    [100_000_000n, "人民币壹佰万元整"],
    [10_000_000_100n, "人民币壹亿零壹元整"],
    [100_000_000_000_100n, "人民币壹兆零壹元整"],
    [1_234_567_890_12n, "人民币壹拾贰亿叁仟肆佰伍拾陆万柒仟捌佰玖拾元壹角贰分"]
  ])("formats %s cents as Chinese uppercase money", (cents, expected) => {
    expect(formatChineseUppercaseMoney(cents)).toBe(expected);
  });

  it.each([
    ["1.5340", "人民币壹元伍角叁分肆厘"], ["0.0001", "人民币零元壹毫"],
    ["1.0001", "人民币壹元零壹毫"], ["0.0101", "人民币零元壹分零壹毫"],
    ["1.1010", "人民币壹元壹角零壹厘"], ["0.0000", "人民币零元整"],
    [null, "待确定"], ["1.5300", "人民币壹元伍角叁分"],
    ["10000000000000000000.0001", "人民币壹仟京元零壹毫"]
  ])("renders exact business amount %s through public DOCX output", (value, uppercase) => {
    const values = requiredValues({ "contract.amount": value ?? "待确定", "contract.amountUppercase": formatChineseUppercaseBusinessAmount(value) });
    const output = renderContractDocx(createDocx(paragraph("{contract.name}|{document.watermark}|{contract.amount}|{contract.amountUppercase}")), { values });
    expect(renderedDocumentXml(output)).toContain(uppercase);
    expect(renderedDocumentXml(output)).toContain(value ?? "待确定");
  });

  it("formats cents without locale-dependent output", () => {
    expect(formatMoneyCents(1_234_567_890_12n)).toBe("1,234,567,890.12");
  });

  it.each([-1n, Number.MAX_SAFE_INTEGER, 1.5])(
    "rejects invalid cents value %s",
    (cents) => {
      expect(() =>
        formatChineseUppercaseMoney(cents as bigint)
      ).toThrow("合同金额格式不正确");
    }
  );
});
