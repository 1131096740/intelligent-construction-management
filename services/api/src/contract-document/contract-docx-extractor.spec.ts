import PizZip from "pizzip";
import {
  CONTRACT_DOCX_EXTRACTION_LIMITS,
  extractContractDocx
} from "./contract-docx-extractor";

function docx(documentXml: string, extra: Record<string, string> = {}) {
  const zip = new PizZip();
  zip.file("word/document.xml", documentXml);
  for (const [path, content] of Object.entries(extra)) zip.file(path, content);
  return zip.generate({ type: "nodebuffer", compression: "DEFLATE" });
}

describe("extractContractDocx", () => {
  it("extracts split runs, tabs, breaks and table cells in stable order", () => {
    const buffer = docx([
      "<w:document><w:body>",
      "<w:p><w:r><w:t>合同　Ａ</w:t></w:r><w:r><w:t>ＢＣ</w:t></w:r><w:tab/><w:t>1</w:t><w:br/><w:t>下一行</w:t></w:p>",
      "<w:tbl><w:tr>",
      "<w:tc><w:p><w:r><w:t>名称</w:t></w:r></w:p><w:p><w:r><w:t>钢材</w:t></w:r></w:p></w:tc>",
      "<w:tc><w:p><w:r><w:t>数量</w:t></w:r><w:r><w:t>10</w:t></w:r></w:p></w:tc>",
      "</w:tr></w:tbl>",
      "<w:p><w:r><w:t>尾段</w:t></w:r></w:p>",
      "</w:body></w:document>"
    ].join(""));

    const first = extractContractDocx(buffer);
    const second = extractContractDocx(buffer);

    expect(first.blocks).toEqual([
      { kind: "paragraph", path: "p:0001", text: "合同 ABC 1 下一行" },
      { kind: "table_cell", path: "tbl:0001/r:0001/c:0001", text: "名称 钢材" },
      { kind: "table_cell", path: "tbl:0001/r:0001/c:0002", text: "数量10" },
      { kind: "paragraph", path: "p:0002", text: "尾段" }
    ]);
    expect(first.normalizedSha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(second).toEqual(first);
  });

  it.each([
    [Buffer.from("not-a-zip"), "合同 DOCX 文件无法读取"],
    [docx("<w:document><w:body><w:p><w:t>未闭合</w:p></w:body></w:document>"), "合同 DOCX XML 结构不正确"],
    [docx("<w:document><w:body><w:p><w:t>非法&amp</w:t></w:p></w:body></w:document>"), "合同 DOCX XML 结构不正确"],
    [new PizZip().file("word/styles.xml", "<styles/>").generate({ type: "nodebuffer" }), "合同 DOCX 缺少正文内容"]
  ])("fails closed for an invalid DOCX", (buffer, message) => {
    expect(() => extractContractDocx(buffer)).toThrow(message);
  });

  it("rejects oversized uncompressed XML before parsing", () => {
    const oversized = "x".repeat(CONTRACT_DOCX_EXTRACTION_LIMITS.maxDocumentXmlBytes + 1);
    const buffer = docx(`<w:document><w:body><w:p><w:t>${oversized}</w:t></w:p></w:body></w:document>`);

    expect(() => extractContractDocx(buffer)).toThrow("合同 DOCX 正文内容过大");
  });

  it("enforces archive entry, single-entry and total-XML limits", () => {
    const manyEntries: Record<string, string> = {};
    for (let index = 0; index < CONTRACT_DOCX_EXTRACTION_LIMITS.maxEntries; index += 1) {
      manyEntries[`custom/item-${index}.bin`] = "x";
    }
    expect(() => extractContractDocx(docx("<w:document><w:body/></w:document>", manyEntries))).toThrow(
      "合同 DOCX 压缩包文件项过多"
    );

    expect(() => extractContractDocx(docx(
      "<w:document><w:body/></w:document>",
      { "word/media/large.bin": "x".repeat(CONTRACT_DOCX_EXTRACTION_LIMITS.maxEntryBytes + 1) }
    ))).toThrow("合同 DOCX 压缩包单项内容过大");

    const xmlPart = "x".repeat(3_260_000);
    const documentText = "x".repeat(1_950_000);
    expect(() => extractContractDocx(docx(
      `<w:document><w:body><w:p><w:t>${documentText}</w:t></w:p></w:body></w:document>`,
      { "word/styles.xml": xmlPart, "word/numbering.xml": xmlPart }
    ))).toThrow("合同 DOCX XML 总内容过大");
  });

  it("rejects paragraph and table count overflow", () => {
    const paragraphs = Array.from(
      { length: CONTRACT_DOCX_EXTRACTION_LIMITS.maxParagraphs + 1 },
      (_, index) => `<w:p><w:t>${index}</w:t></w:p>`
    ).join("");
    expect(() => extractContractDocx(docx(`<w:document><w:body>${paragraphs}</w:body></w:document>`))).toThrow(
      "合同 DOCX 段落数量超过系统限制"
    );

    const tables = Array.from(
      { length: CONTRACT_DOCX_EXTRACTION_LIMITS.maxTables + 1 },
      () => "<w:tbl><w:tr><w:tc><w:p><w:t>x</w:t></w:p></w:tc></w:tr></w:tbl>"
    ).join("");
    expect(() => extractContractDocx(docx(`<w:document><w:body>${tables}</w:body></w:document>`))).toThrow(
      "合同 DOCX 表格数量超过系统限制"
    );
  });

  it("rejects normalized character overflow", () => {
    const text = "字".repeat(CONTRACT_DOCX_EXTRACTION_LIMITS.maxCharacters + 1);
    expect(() => extractContractDocx(docx(
      `<w:document><w:body><w:p><w:t>${text}</w:t></w:p></w:body></w:document>`
    ))).toThrow("合同 DOCX 正文字符数量超过系统限制");
  });

  it("rejects forged ZIP uncompressedSize headers without trusting central directory metadata", () => {
    const oversized = "A".repeat(CONTRACT_DOCX_EXTRACTION_LIMITS.maxEntryBytes + 128);
    const buffer = docx("<w:document><w:body/></w:document>", {
      "word/media/bomb.bin": oversized
    });
    // Tamper declared uncompressedSize down to 16 bytes
    let eocdOffset = -1;
    for (let i = buffer.length - 22; i >= 0; i -= 1) {
      if (buffer.readUInt32LE(i) === 0x06054b50) {
        eocdOffset = i;
        break;
      }
    }
    const entryCount = buffer.readUInt16LE(eocdOffset + 10);
    let cursor = buffer.readUInt32LE(eocdOffset + 16);
    for (let i = 0; i < entryCount; i += 1) {
      const nameLen = buffer.readUInt16LE(cursor + 28);
      const extraLen = buffer.readUInt16LE(cursor + 30);
      const commentLen = buffer.readUInt16LE(cursor + 32);
      const name = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
      if (name === "word/media/bomb.bin") {
        buffer.writeUInt32LE(16, cursor + 24);
        const localOffset = buffer.readUInt32LE(cursor + 42);
        buffer.writeUInt32LE(16, localOffset + 22);
      }
      cursor += 46 + nameLen + extraLen + commentLen;
    }

    expect(() => extractContractDocx(buffer)).toThrow("合同 DOCX 压缩包单项内容过大");
  });

  it("rejects external rels and split instrText active fields during extraction", () => {
    const withExternalRel = docx("<w:document><w:body><w:p><w:t>ok</w:t></w:p></w:body></w:document>", {
      "word/_rels/document.xml.rels":
        '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" TargetMode="external" Target="file:///etc/passwd"/></Relationships>'
    });
    expect(() => extractContractDocx(withExternalRel)).toThrow(
      "合同正文文件无法安全转换，请核对文件内容"
    );

    const withSplitField = docx(
      '<w:document><w:body><w:p><w:r><w:instrText>INC</w:instrText></w:r><w:r><w:instrText>LUDEPICTURE "http://169.254.169.254/latest/meta-data/"</w:instrText></w:r></w:p></w:body></w:document>'
    );
    expect(() => extractContractDocx(withSplitField)).toThrow(
      "合同正文文件无法安全转换，请核对文件内容"
    );
  });
});
