import PizZip from "pizzip";
import { buildSyntheticZip } from "../file/bounded-xlsx.test-support";
import { readLayoutSourcePositions } from "./layout-field-mapping";

const WORD_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const RELS_NS = 'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"';

function buildLayoutDocx(body: string, extra: Record<string, string> = {}): Buffer {
  const zip = new PizZip();
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8"?><w:document ${WORD_NS}><w:body>${body}</w:body></w:document>`
  );
  for (const [entryPath, content] of Object.entries(extra)) zip.file(entryPath, content);
  return zip.generate({ type: "nodebuffer", compression: "DEFLATE" });
}

describe("layout-field-mapping OOXML security checks", () => {
  it("reads clean layout positions", () => {
    const source = buildLayoutDocx("<w:p><w:r><w:t>甲方：示例公司</w:t></w:r></w:p>");
    const result = readLayoutSourcePositions(source);
    expect(result.positions).toHaveLength(1);
    expect(result.positions[0]?.text).toBe("甲方：示例公司");
  });

  it("rejects lowercase TargetMode=external, uppercase .RELS, and UNC paths", () => {
    const lowercaseExternal = buildLayoutDocx("<w:p><w:r><w:t>ok</w:t></w:r></w:p>", {
      "word/_rels/DOCUMENT.XML.RELS": `<?xml version="1.0"?><Relationships ${RELS_NS}><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" TargetMode="external" Target="http://169.254.169.254/latest/meta-data/"/></Relationships>`
    });
    expect(() => readLayoutSourcePositions(lowercaseExternal)).toThrow(
      "模板包含外部文件引用，请移除后重新上传"
    );

    const uncTarget = buildLayoutDocx("<w:p><w:r><w:t>ok</w:t></w:r></w:p>", {
      "word/_rels/document.xml.rels": `<?xml version="1.0"?><Relationships ${RELS_NS}><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="\\\\attacker\\share\\x.png"/></Relationships>`
    });
    expect(() => readLayoutSourcePositions(uncTarget)).toThrow(
      "模板包含外部文件引用，请移除后重新上传"
    );
  });

  it("rejects split instrText active fields and DDE/LINK/WEBSERVICE instructions", () => {
    const splitField = buildLayoutDocx(
      "<w:p><w:r><w:instrText>Inc</w:instrText></w:r><w:r><w:instrText>ludeText \"/etc/passwd\"</w:instrText></w:r></w:p>"
    );
    expect(() => readLayoutSourcePositions(splitField)).toThrow(
      "模板包含外部或可执行内容，请移除后重新上传"
    );

    const ddeField = buildLayoutDocx(
      '<w:p><w:fldSimple w:instr=\'DDE "cmd" "/c id"\'/></w:p>'
    );
    expect(() => readLayoutSourcePositions(ddeField)).toThrow(
      "模板包含外部或可执行内容，请移除后重新上传"
    );
  });

  it("rejects forged ZIP uncompressedSize bombs without trusting central directory metadata", () => {
    const forgedBomb = buildSyntheticZip([
      {
        name: "word/document.xml",
        content: Buffer.from(
          `<?xml version="1.0" encoding="UTF-8"?><w:document ${WORD_NS}><w:body><w:p><w:r><w:t>${"a".repeat(250_000)}</w:t></w:r></w:p></w:body></w:document>`,
          "utf8"
        ),
        declaredUncompressedBytes: 16
      }
    ]);
    expect(() => readLayoutSourcePositions(forgedBomb)).toThrow(
      "Word 模板结构无法安全解析"
    );
  });
});
