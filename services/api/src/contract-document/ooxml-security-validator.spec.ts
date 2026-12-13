import * as ExcelJS from "exceljs";
import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import PizZip from "pizzip";
import {
  assertSafeOoxmlArchive,
  inspectSafeOoxmlArchive,
  OoxmlSecurityError
} from "./ooxml-security-validator";

const WORD_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const RELS_NS = 'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"';
const R_NS = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

function buildDocx(
  documentBody: string,
  extraEntries: Record<string, string | Buffer> = {}
): Buffer {
  const zip = new PizZip();
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8"?><w:document ${WORD_NS} ${R_NS}><w:body>${documentBody}</w:body></w:document>`
  );
  for (const [entryPath, content] of Object.entries(extraEntries)) {
    zip.file(entryPath, content);
  }
  return zip.generate({ type: "nodebuffer", compression: "DEFLATE" });
}

function buildXlsx(
  workbookBody: string,
  extraEntries: Record<string, string | Buffer> = {}
): Buffer {
  const zip = new PizZip();
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${workbookBody}</workbook>`
  );
  for (const [entryPath, content] of Object.entries(extraEntries)) {
    zip.file(entryPath, content);
  }
  return zip.generate({ type: "nodebuffer", compression: "DEFLATE" });
}

function walkDocxFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkDocxFiles(full));
    } else if (full.endsWith(".docx")) {
      results.push(full);
    }
  }
  return results;
}

function tamperCentralDirectoryUncompressedSize(
  zipBuffer: Buffer,
  targetEntryName: string,
  forgedUncompressedSize: number
): Buffer {
  const copy = Buffer.from(zipBuffer);
  let eocdOffset = -1;
  for (let offset = copy.length - 22; offset >= 0; offset -= 1) {
    if (copy.readUInt32LE(offset) === 0x06054b50) {
      eocdOffset = offset;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error("EOCD not found");
  const entryCount = copy.readUInt16LE(eocdOffset + 10);
  let cursor = copy.readUInt32LE(eocdOffset + 16);
  for (let i = 0; i < entryCount; i += 1) {
    const nameLen = copy.readUInt16LE(cursor + 28);
    const extraLen = copy.readUInt16LE(cursor + 30);
    const commentLen = copy.readUInt16LE(cursor + 32);
    const name = copy.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    if (name === targetEntryName) {
      copy.writeUInt32LE(forgedUncompressedSize, cursor + 24);
      const localOffset = copy.readUInt32LE(cursor + 42);
      copy.writeUInt32LE(forgedUncompressedSize, localOffset + 22);
      return copy;
    }
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`Entry ${targetEntryName} not found`);
}

function expectSecurityCode(fn: () => unknown, code: OoxmlSecurityError["code"]) {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(OoxmlSecurityError);
  expect((caught as OoxmlSecurityError).code).toBe(code);
}

describe("ooxml-security-validator", () => {
  it("accepts clean DOCX with internal relative targets and benign PAGE/NUMPAGES fields", () => {
    const docx = buildDocx(
      [
        "<w:p>",
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r>',
        '<w:r><w:instrText xml:space="preserve"> PAGE \\* MERGEFORMAT </w:instrText></w:r>',
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r>',
        "<w:r><w:t>1</w:t></w:r>",
        '<w:r><w:fldChar w:fldCharType="end"/></w:r>',
        "</w:p>",
        "<w:p>",
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r>',
        '<w:r><w:instrText> NUMPAGES \\* ARABIC </w:instrText></w:r>',
        '<w:r><w:fldChar w:fldCharType="end"/></w:r>',
        "</w:p>"
      ].join(""),
      {
        "word/_rels/document.xml.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships ${RELS_NS}><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../customXml/item1.xml"/></Relationships>`,
        "customXml/item1.xml": '<?xml version="1.0" encoding="UTF-8"?><root/>'
      }
    );

    const result = inspectSafeOoxmlArchive(docx, "docx");
    expect(result.entryByName.has("word/document.xml")).toBe(true);
  });

  it("accepts all built-in DOCX templates in repository assets", () => {
    const assetsDir = path.resolve(__dirname, "../../assets");
    const files = walkDocxFiles(assetsDir);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(() => assertSafeOoxmlArchive(readFileSync(file), "docx")).not.toThrow();
    }
  });

  it("accepts a real ExcelJS-generated XLSX workbook with Print_Area", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("本期结算明细");
    sheet.addRow(["清单编码/行号", "清单项名称"]);
    sheet.addRow(["TEST-001", "正常计价行"]);
    sheet.pageSetup.printArea = "A1:B2";
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());

    expect(() => assertSafeOoxmlArchive(buffer, "xlsx")).not.toThrow();
  });

  it("rejects non-ZIP / spoofed magic buffers including polyglots with prepended HTML", () => {
    expectSecurityCode(
      () => assertSafeOoxmlArchive(Buffer.from("<html><script>alert(1)</script></html>"), "docx"),
      "INVALID_ZIP_MAGIC"
    );
    expectSecurityCode(
      () => assertSafeOoxmlArchive(Buffer.from("%PDF-1.7\n1 0 obj"), "docx"),
      "INVALID_ZIP_MAGIC"
    );
    const validDocx = buildDocx("<w:p><w:r><w:t>ok</w:t></w:r></w:p>");
    const polyglot = Buffer.concat([Buffer.from("<html>"), validDocx]);
    expectSecurityCode(() => assertSafeOoxmlArchive(polyglot, "docx"), "INVALID_ZIP_MAGIC");
  });

  it("rejects forged ZIP uncompressedSize headers and real decompression bombs", () => {
    const largePayload = "A".repeat(250_000);
    const compressedDocx = buildDocx(`<w:p><w:r><w:t>${largePayload}</w:t></w:r></w:p>`);
    // Forge header so declared uncompressedSize claims 100 bytes while actual inflated stream is >250KB
    const forgedBomb = tamperCentralDirectoryUncompressedSize(
      compressedDocx,
      "word/document.xml",
      100
    );

    // Exceeds actual maxEntryBytes during inflateRawSync even though header lies (100 bytes)
    expectSecurityCode(
      () => assertSafeOoxmlArchive(forgedBomb, "docx", { maxEntryBytes: 64_000 }),
      "ENTRY_TOO_LARGE"
    );
    // Even within maxEntryBytes, forged mismatch between header and real inflated size is rejected
    expectSecurityCode(
      () => assertSafeOoxmlArchive(forgedBomb, "docx", { maxEntryBytes: 1_000_000 }),
      "INVALID_ZIP_STRUCTURE"
    );
  });

  it("rejects XXE DOCTYPE/ENTITY declarations in any XML or RELS part", () => {
    const xxeDocx = buildDocx("<w:p><w:r><w:t>ok</w:t></w:r></w:p>", {
      "word/styles.xml":
        '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><w:styles/>'
    });
    expectSecurityCode(() => assertSafeOoxmlArchive(xxeDocx, "docx"), "XXE_DETECTED");

    const xxeRels = buildXlsx("<sheets/>", {
      "_rels/.rels":
        '<?xml version="1.0"?><!DOCTYPE rels [<!ENTITY e SYSTEM "http://127.0.0.1/">]><Relationships/>'
    });
    expectSecurityCode(() => assertSafeOoxmlArchive(xxeRels, "xlsx"), "XXE_DETECTED");
  });

  it("rejects UTF-16LE encoded rels smuggling", () => {
    const utf16Rels = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from(
        `<Relationships ${RELS_NS}><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" TargetMode="External" Target="file:///etc/passwd"/></Relationships>`,
        "utf16le"
      )
    ]);
    const docx = buildDocx("<w:p><w:r><w:t>ok</w:t></w:r></w:p>", {
      "word/_rels/document.xml.rels": utf16Rels
    });
    expectSecurityCode(() => assertSafeOoxmlArchive(docx, "docx"), "INVALID_XML");
  });

  it.each([
    [
      "TargetMode=External (lowercase) with http URL",
      "word/_rels/document.xml.rels",
      `<Relationships ${RELS_NS}><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" TargetMode="external" Target="http://169.254.169.254/latest/meta-data/"/></Relationships>`
    ],
    [
      "Uppercase .RELS extension with file:// URI",
      "word/_rels/DOCUMENT.XML.RELS",
      `<Relationships ${RELS_NS}><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="file:///etc/passwd"/></Relationships>`
    ],
    [
      "UNC backslash path without TargetMode",
      "word/_rels/document.xml.rels",
      `<Relationships ${RELS_NS}><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="\\\\attacker.example\\share\\logo.png"/></Relationships>`
    ],
    [
      "Protocol-relative URL //host/path",
      "word/_rels/document.xml.rels",
      `<Relationships ${RELS_NS}><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="//127.0.0.1:3000/api/health"/></Relationships>`
    ],
    [
      "Path traversal escaping ZIP package root",
      "word/_rels/document.xml.rels",
      `<Relationships ${RELS_NS}><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../../etc/passwd"/></Relationships>`
    ],
    [
      "attachedTemplate relationship type",
      "word/_rels/settings.xml.rels",
      `<Relationships ${RELS_NS}><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate" Target="evil.dotm"/></Relationships>`
    ]
  ])("rejects external or escaping OOXML relationship: %s", (_label, relsPath, relsXml) => {
    const docx = buildDocx("<w:p><w:r><w:t>ok</w:t></w:r></w:p>", {
      [relsPath]: `<?xml version="1.0" encoding="UTF-8"?>${relsXml}`
    });
    expectSecurityCode(() => assertSafeOoxmlArchive(docx, "docx"), "EXTERNAL_RELATIONSHIP");
  });

  it("rejects split <w:instrText> active fields (with or without fldChar, mixed case, header/footer)", () => {
    // 1. Split across multiple <w:instrText> inside fldChar with mixed case
    const splitInFldChar = buildDocx(
      [
        "<w:p>",
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r>',
        "<w:r><w:instrText>InCl</w:instrText></w:r>",
        "<w:r><w:instrText>uDePiC</w:instrText></w:r>",
        '<w:r><w:instrText>tUrE "file:///etc/passwd"</w:instrText></w:r>',
        '<w:r><w:fldChar w:fldCharType="end"/></w:r>',
        "</w:p>"
      ].join("")
    );
    expectSecurityCode(
      () => assertSafeOoxmlArchive(splitInFldChar, "docx"),
      "ACTIVE_FIELD_OR_EXTERNAL_CONTENT"
    );

    // 2. Split across <w:instrText> WITHOUT fldChar
    const splitWithoutFldChar = buildDocx(
      "<w:p><w:r><w:instrText>INC</w:instrText></w:r><w:r><w:instrText>LUDETEXT \"/etc/jiangkong/api.env\"</w:instrText></w:r></w:p>"
    );
    expectSecurityCode(
      () => assertSafeOoxmlArchive(splitWithoutFldChar, "docx"),
      "ACTIVE_FIELD_OR_EXTERNAL_CONTENT"
    );

    // 3. Split across paragraphs inside a single fldChar begin...end
    const splitAcrossParagraphs = buildDocx(
      [
        '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>DD</w:instrText></w:r></w:p>',
        '<w:p><w:r><w:instrText>EAUTO c:\\windows\\system32\\cmd.exe</w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
      ].join("")
    );
    expectSecurityCode(
      () => assertSafeOoxmlArchive(splitAcrossParagraphs, "docx"),
      "ACTIVE_FIELD_OR_EXTERNAL_CONTENT"
    );

    // 4. Hidden in word/header1.xml via fldSimple (LINK, IMPORT, WEBSERVICE, DDE)
    for (const instr of [
      'LINK Excel.Sheet.8 "file:///etc/passwd"',
      'IMPORT "http://127.0.0.1/secret"',
      'WEBSERVICE "http://169.254.169.254/latest/meta-data"',
      'DDE "cmd" "/c id"'
    ]) {
      const inHeader = buildDocx("<w:p><w:r><w:t>ok</w:t></w:r></w:p>", {
        "word/header1.xml": `<?xml version="1.0" encoding="UTF-8"?><w:hdr ${WORD_NS}><w:p><w:fldSimple w:instr='${instr}'/></w:p></w:hdr>`
      });
      expectSecurityCode(
        () => assertSafeOoxmlArchive(inHeader, "docx"),
        "ACTIVE_FIELD_OR_EXTERNAL_CONTENT"
      );
    }
  });

  it("rejects dangerous DOCX elements (altChunk, OLEObject, r:link) and XLSX external formulas", () => {
    const altChunkDocx = buildDocx('<w:altChunk r:id="rId1"/>');
    expectSecurityCode(
      () => assertSafeOoxmlArchive(altChunkDocx, "docx"),
      "ACTIVE_FIELD_OR_EXTERNAL_CONTENT"
    );

    const linkedImageDocx = buildDocx(
      '<w:p><w:r><a:blip xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" r:link="rId1"/></w:r></w:p>'
    );
    expectSecurityCode(
      () => assertSafeOoxmlArchive(linkedImageDocx, "docx"),
      "EXTERNAL_RELATIONSHIP"
    );

    const webserviceXlsx = buildXlsx("<sheets/>", {
      "xl/worksheets/sheet1.xml":
        '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><f>WEBSERVICE("http://169.254.169.254/latest/meta-data/")</f></c></row></sheetData></worksheet>'
    });
    expectSecurityCode(
      () => assertSafeOoxmlArchive(webserviceXlsx, "xlsx"),
      "ACTIVE_FIELD_OR_EXTERNAL_CONTENT"
    );

    const externalRefDefinedName = buildXlsx(
      '<definedNames><definedName name="leak">\'file:///etc/passwd\'#$A$1</definedName></definedNames>'
    );
    expectSecurityCode(
      () => assertSafeOoxmlArchive(externalRefDefinedName, "xlsx"),
      "ACTIVE_FIELD_OR_EXTERNAL_CONTENT"
    );
  });
});
