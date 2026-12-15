import { access, readFile, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import PizZip from "pizzip";
import {
  CONVERSION_TIMEOUT_MS,
  OFFICE_PREVIEW_MAX_BYTES,
  OfficeAttachmentValidationError,
  convertDocxToPdf,
  convertOfficeAttachmentToPdf,
  convertXlsxToPdf,
  type ExecFileRunner
} from "./libreoffice-converter";

const WORD_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const RELS_NS = 'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"';

function validDocx(
  body = "<w:p><w:r><w:t>合同正文</w:t></w:r></w:p>",
  extra: Record<string, string> = {}
): Buffer {
  const zip = new PizZip();
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8"?><w:document ${WORD_NS}><w:body>${body}</w:body></w:document>`
  );
  for (const [name, content] of Object.entries(extra)) zip.file(name, content);
  return zip.generate({ type: "nodebuffer", compression: "DEFLATE" });
}

function validXlsx(extra: Record<string, string> = {}): Buffer {
  const zip = new PizZip();
  zip.file(
    "xl/workbook.xml",
    '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets/></workbook>'
  );
  for (const [name, content] of Object.entries(extra)) zip.file(name, content);
  return zip.generate({ type: "nodebuffer", compression: "DEFLATE" });
}

describe("LibreOffice converter", () => {
  const originalCommand = process.env.DOC_CONVERTER_COMMAND;
  const originalAllowedFonts = process.env.DOC_ALLOWED_FONTS;
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  const originalCosSecret = process.env.COS_SECRET_KEY;
  const originalLedgerSecret = process.env.OPERATING_LEDGER_DB_WRITE_SECRET;
  const originalFontconfigFile = process.env.FONTCONFIG_FILE;

  afterEach(() => {
    if (originalCommand === undefined) delete process.env.DOC_CONVERTER_COMMAND;
    else process.env.DOC_CONVERTER_COMMAND = originalCommand;
    if (originalAllowedFonts === undefined) delete process.env.DOC_ALLOWED_FONTS;
    else process.env.DOC_ALLOWED_FONTS = originalAllowedFonts;
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalJwtSecret === undefined) delete process.env.JWT_ACCESS_SECRET;
    else process.env.JWT_ACCESS_SECRET = originalJwtSecret;
    if (originalCosSecret === undefined) delete process.env.COS_SECRET_KEY;
    else process.env.COS_SECRET_KEY = originalCosSecret;
    if (originalLedgerSecret === undefined) delete process.env.OPERATING_LEDGER_DB_WRITE_SECRET;
    else process.env.OPERATING_LEDGER_DB_WRITE_SECRET = originalLedgerSecret;
    if (originalFontconfigFile === undefined) delete process.env.FONTCONFIG_FILE;
    else process.env.FONTCONFIG_FILE = originalFontconfigFile;
  });

  it("calls LibreOffice with exact headless PDF conversion arguments and pruned isolated environment", async () => {
    process.env.DOC_CONVERTER_COMMAND = "/opt/libreoffice/soffice";
    process.env.DOC_ALLOWED_FONTS = "Noto Sans CJK SC";
    process.env.DATABASE_URL = "postgresql://secret-db-credentials@127.0.0.1/prod";
    process.env.JWT_ACCESS_SECRET = "super-secret-jwt-access-key";
    process.env.COS_SECRET_KEY = "super-secret-cos-key";
    process.env.OPERATING_LEDGER_DB_WRITE_SECRET = "super-secret-ledger-key";
    process.env.FONTCONFIG_FILE = "/etc/fonts/fonts.conf";
    const sampleDocx = validDocx();
    const calls: Array<{
      command: string;
      args: string[];
      options: { timeout: number; env?: NodeJS.ProcessEnv; cwd?: string };
    }> = [];
    let tempDir = "";
    const runner: ExecFileRunner = async (command, args, options) => {
      calls.push({ command, args, options });
      tempDir = args[5];
      expect(await readFile(args[6])).toEqual(sampleDocx);
      await writeFile(path.join(tempDir, "input.pdf"), Buffer.from("%PDF-result"));
      return {};
    };

    const result = await convertDocxToPdf(
      sampleDocx,
      ["Noto Sans CJK SC"],
      { runner, platform: "darwin" }
    );

    expect(result).toEqual(Buffer.from("%PDF-result"));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe("/opt/libreoffice/soffice");
    expect(calls[0]?.args).toEqual([
      `-env:UserInstallation=${pathToFileURL(path.join(tempDir, "profile")).href}`,
      "--headless",
      "--convert-to",
      "pdf",
      "--outdir",
      tempDir,
      path.join(tempDir, "input.docx")
    ]);
    expect(calls[0]?.options.timeout).toBe(CONVERSION_TIMEOUT_MS);
    expect(calls[0]?.options.cwd).toBe(tempDir);
    const childEnv = calls[0]?.options.env ?? {};
    expect(childEnv.HOME).toBe(path.join(tempDir, "home"));
    expect(childEnv.TMPDIR).toBe(path.join(tempDir, "tmp"));
    expect(childEnv.XDG_CACHE_HOME).toBe(path.join(tempDir, "cache"));
    expect(childEnv.XDG_CONFIG_HOME).toBe(path.join(tempDir, "config"));
    expect(childEnv.FONTCONFIG_FILE).toBe("/etc/fonts/fonts.conf");
    expect(childEnv.DATABASE_URL).toBeUndefined();
    expect(childEnv.JWT_ACCESS_SECRET).toBeUndefined();
    expect(childEnv.COS_SECRET_KEY).toBeUndefined();
    expect(childEnv.OPERATING_LEDGER_DB_WRITE_SECRET).toBeUndefined();
    await expect(access(tempDir)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("converts an XLSX source through the same isolated LibreOffice path", async () => {
    const sampleXlsx = validXlsx();
    let inputPath = "";
    const runner: ExecFileRunner = async (_command, args) => {
      inputPath = args[6];
      expect(inputPath).toMatch(/input\.xlsx$/);
      expect(await readFile(inputPath)).toEqual(sampleXlsx);
      await writeFile(path.join(args[5], "input.pdf"), Buffer.from("%PDF-xlsx"));
      return {};
    };

    await expect(
      convertXlsxToPdf(sampleXlsx, { runner, platform: "darwin" })
    ).resolves.toEqual(Buffer.from("%PDF-xlsx"));
    await expect(access(path.dirname(inputPath))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects malicious DOCX/XLSX payloads before invoking soffice", async () => {
    const runner = jest.fn<ReturnType<ExecFileRunner>, Parameters<ExecFileRunner>>();

    // Spoofed magic bytes (HTML disguised as DOCX)
    await expect(
      convertDocxToPdf(Buffer.from("<html><body>not a docx</body></html>"), [], {
        runner,
        platform: "darwin"
      })
    ).rejects.toThrow("合同正文文件无法安全转换，请核对文件内容");

    // External relationship in .rels
    const externalRelDocx = validDocx("<w:p><w:r><w:t>ok</w:t></w:r></w:p>", {
      "word/_rels/document.xml.rels": `<?xml version="1.0"?><Relationships ${RELS_NS}><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" TargetMode="External" Target="file:///etc/jiangkong/api.env"/></Relationships>`
    });
    await expect(
      convertDocxToPdf(externalRelDocx, [], { runner, platform: "darwin" })
    ).rejects.toThrow("合同正文文件无法安全转换，请核对文件内容");

    // Split instrText active field (INCLUDEPICTURE)
    const splitFieldDocx = validDocx(
      "<w:p><w:r><w:instrText>INC</w:instrText></w:r><w:r><w:instrText>LUDEPICTURE \"http://169.254.169.254/latest/meta-data/\"</w:instrText></w:r></w:p>"
    );
    await expect(
      convertDocxToPdf(splitFieldDocx, [], { runner, platform: "darwin" })
    ).rejects.toThrow("合同正文文件无法安全转换，请核对文件内容");

    // XLSX WEBSERVICE SSRF formula
    const webserviceXlsx = validXlsx({
      "xl/worksheets/sheet1.xml":
        '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><f>WEBSERVICE("http://127.0.0.1:3000/api/health")</f></c></row></sheetData></worksheet>'
    });
    await expect(
      convertXlsxToPdf(webserviceXlsx, { runner, platform: "darwin" })
    ).rejects.toThrow("结算模板文件无法安全转换，请核对文件内容");

    expect(runner).not.toHaveBeenCalled();
  });

  it("checks trimmed unique declared fonts with fc-match on Linux using pruned env", async () => {
    process.env.DOC_CONVERTER_COMMAND = "soffice";
    process.env.DOC_ALLOWED_FONTS = "宋体, Noto Sans CJK SC";
    process.env.DATABASE_URL = "postgresql://secret";
    const calls: Array<{ command: string; args: string[]; env?: NodeJS.ProcessEnv }> = [];
    const runner: ExecFileRunner = async (command, args, options) => {
      calls.push({ command, args, env: options.env });
      if (command === "fc-match") {
        return { stdout: args[2] };
      }
      await writeFile(path.join(args[5], "input.pdf"), Buffer.from("%PDF"));
      return {};
    };

    await convertDocxToPdf(
      validDocx(),
      [" 宋体 ", "宋体", "Noto Sans CJK SC"],
      { runner, platform: "linux" }
    );

    expect(calls.slice(0, 2).map(({ command, args }) => ({ command, args }))).toEqual([
      { command: "fc-match", args: ["--format", "%{family}", "宋体"] },
      {
        command: "fc-match",
        args: ["--format", "%{family}", "Noto Sans CJK SC"]
      }
    ]);
    expect(calls[0]?.env?.DATABASE_URL).toBeUndefined();
    expect(calls[2]?.command).toBe("soffice");
    expect(calls[2]?.env?.DATABASE_URL).toBeUndefined();
  });

  it("compares allowed, declared, and host font names case-insensitively", async () => {
    process.env.DOC_ALLOWED_FONTS = " noto SANS cjk sc ";
    const runner: ExecFileRunner = async (command, args) => {
      if (command === "fc-match") return { stdout: "NOTO SANS CJK SC" };
      await writeFile(path.join(args[5], "input.pdf"), Buffer.from("%PDF"));
      return {};
    };

    await expect(
      convertDocxToPdf(validDocx(), [" Noto Sans CJK SC "], {
        runner,
        platform: "linux"
      })
    ).resolves.toEqual(Buffer.from("%PDF"));
  });

  it("rejects declared fonts outside DOC_ALLOWED_FONTS on every platform", async () => {
    process.env.DOC_ALLOWED_FONTS = "宋体";
    const runner = jest.fn<ReturnType<ExecFileRunner>, Parameters<ExecFileRunner>>();

    await expect(
      convertDocxToPdf(validDocx(), [" 仿宋 "], {
        runner,
        platform: "darwin"
      })
    ).rejects.toThrow("合同文档包含不允许的字体，请按模板字体规范调整");
    expect(runner).not.toHaveBeenCalled();
  });

  it("rejects an allowed font unavailable on the Linux conversion host", async () => {
    process.env.DOC_ALLOWED_FONTS = "宋体";
    const runner: ExecFileRunner = async () => ({ stdout: "DejaVu Sans" });

    await expect(
      convertDocxToPdf(validDocx(), ["宋体"], {
        runner,
        platform: "linux"
      })
    ).rejects.toThrow("合同文档所需字体在转换服务中不可用，请联系管理员");
  });

  it("returns a clear error with cause when the converter executable is missing", async () => {
    const cause = Object.assign(new Error("spawn soffice ENOENT"), { code: "ENOENT" });
    const runner: ExecFileRunner = async () => {
      throw cause;
    };

    const conversion = convertDocxToPdf(validDocx(), [], {
      runner,
      platform: "darwin"
    });

    await expect(conversion).rejects.toThrow(
      "合同 PDF 转换服务不可用，请联系管理员"
    );
    await expect(conversion).rejects.not.toMatchObject({ cause });
  });

  it("returns a clear error with cause on nonzero converter exit and cleans temp files", async () => {
    const cause = Object.assign(new Error("conversion failed"), { code: 1 });
    let tempDir = "";
    const runner: ExecFileRunner = async (_command, args) => {
      tempDir = args[5];
      throw cause;
    };

    const conversion = convertDocxToPdf(validDocx(), [], {
      runner,
      platform: "darwin"
    });

    await expect(conversion).rejects.toThrow("合同 PDF 转换失败，请稍后重试");
    await expect(conversion).rejects.not.toMatchObject({ cause });
    await expect(access(tempDir)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([
    { killed: true },
    { code: "ETIMEDOUT" },
    { signal: "SIGTERM" }
  ])("returns a clear timeout error with cause for %o", async (timeoutDetails) => {
    const cause = Object.assign(new Error("conversion stopped"), timeoutDetails);
    let tempDir = "";
    const runner: ExecFileRunner = async (_command, args) => {
      tempDir = args[5];
      throw cause;
    };

    const conversion = convertDocxToPdf(validDocx(), [], {
      runner,
      platform: "darwin"
    });

    await expect(conversion).rejects.toThrow(
      "合同 PDF 转换超时，请稍后重试"
    );
    await expect(conversion).rejects.not.toMatchObject({ cause });
    await expect(access(tempDir)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("returns a clear error when LibreOffice produces no PDF and cleans temp files", async () => {
    let tempDir = "";
    const runner: ExecFileRunner = async (_command, args) => {
      tempDir = args[5];
      return {};
    };

    const conversion = convertDocxToPdf(validDocx(), [], {
      runner,
      platform: "darwin"
    });

    await expect(conversion).rejects.toThrow(
      "合同 PDF 转换未生成输出文件，请稍后重试"
    );
    await expect(access(tempDir)).rejects.toMatchObject({ code: "ENOENT" });
  });

  describe("convertOfficeAttachmentToPdf", () => {
    const validOle2Buffer = () =>
      Buffer.concat([
        Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
        Buffer.from("legacy-office-body")
      ]);

    it.each([
      { ext: "doc" as const, payload: () => validOle2Buffer() },
      { ext: "xls" as const, payload: () => validOle2Buffer() },
      { ext: "docx" as const, payload: () => validDocx() },
      { ext: "xlsx" as const, payload: () => validXlsx() }
    ])(
      "converts .$ext attachments via isolated headless soffice without formal font whitelist checks and cleans up tempDir",
      async ({ ext, payload }) => {
        process.env.DOC_ALLOWED_FONTS = "仅允许某一种极少见字体";
        const source = payload();
        const calls: Array<{ command: string; args: string[]; env?: NodeJS.ProcessEnv }> = [];
        let tempDir = "";
        const runner: ExecFileRunner = async (command, args, options) => {
          calls.push({ command, args, env: options.env });
          tempDir = args[5];
          expect(args[6]).toBe(path.join(tempDir, `input.${ext}`));
          expect(await readFile(args[6])).toEqual(source);
          await writeFile(path.join(tempDir, "input.pdf"), Buffer.from(`%PDF-${ext}`));
          return {};
        };

        const result = await convertOfficeAttachmentToPdf(source, ext, {
          runner,
          platform: "linux"
        });

        expect(result).toEqual(Buffer.from(`%PDF-${ext}`));
        expect(calls).toHaveLength(1);
        expect(calls[0]?.command).not.toBe("fc-match");
        expect(calls[0]?.args.slice(1, 5)).toEqual([
          "--headless",
          "--convert-to",
          "pdf",
          "--outdir"
        ]);
        await expect(access(tempDir)).rejects.toMatchObject({ code: "ENOENT" });
      }
    );

    it.each(["doc", "xls"] as const)(
      "rejects spoofed non-OLE2 .%s payloads before invoking soffice",
      async (ext) => {
        const runner = jest.fn<ReturnType<ExecFileRunner>, Parameters<ExecFileRunner>>();
        for (const spoofed of [
          Buffer.from("<html><body>spoofed</body></html>"),
          Buffer.from("%PDF-1.4 fake"),
          validDocx(),
          Buffer.from([0xd0, 0xcf, 0x11])
        ]) {
          await expect(
            convertOfficeAttachmentToPdf(spoofed, ext, { runner, platform: "linux" })
          ).rejects.toThrow(OfficeAttachmentValidationError);
        }
        expect(runner).not.toHaveBeenCalled();
      }
    );

    it("rejects malicious OOXML .docx and .xlsx attachments before invoking soffice", async () => {
      const runner = jest.fn<ReturnType<ExecFileRunner>, Parameters<ExecFileRunner>>();

      const externalRelDocx = validDocx("<w:p><w:r><w:t>ok</w:t></w:r></w:p>", {
        "word/_rels/document.xml.rels": `<?xml version="1.0"?><Relationships ${RELS_NS}><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" TargetMode="External" Target="file:///etc/passwd"/></Relationships>`
      });
      await expect(
        convertOfficeAttachmentToPdf(externalRelDocx, "docx", { runner, platform: "linux" })
      ).rejects.toThrow("附件文件无法安全转换预览，请核对文件内容或下载原文件查看");

      const webserviceXlsx = validXlsx({
        "xl/worksheets/sheet1.xml":
          '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><f>WEBSERVICE("http://127.0.0.1:3000/api/health")</f></c></row></sheetData></worksheet>'
      });
      await expect(
        convertOfficeAttachmentToPdf(webserviceXlsx, "xlsx", { runner, platform: "linux" })
      ).rejects.toThrow("附件文件无法安全转换预览，请核对文件内容或下载原文件查看");

      expect(runner).not.toHaveBeenCalled();
    });

    it("rejects empty and oversized (>30 MB) attachment buffers before invoking soffice", async () => {
      const runner = jest.fn<ReturnType<ExecFileRunner>, Parameters<ExecFileRunner>>();

      await expect(
        convertOfficeAttachmentToPdf(Buffer.alloc(0), "doc", { runner, platform: "linux" })
      ).rejects.toThrow("附件内容为空，无法转换为预览 PDF");

      const oversized = Buffer.alloc(OFFICE_PREVIEW_MAX_BYTES + 1);
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(oversized, 0);
      await expect(
        convertOfficeAttachmentToPdf(oversized, "doc", { runner, platform: "linux" })
      ).rejects.toThrow("附件体积超过在线预览上限（30 MB），请下载原文件查看");

      expect(runner).not.toHaveBeenCalled();
    });

    it("maps converter ENOENT, timeout, failure, and missing PDF output for attachments", async () => {
      await expect(
        convertOfficeAttachmentToPdf(validOle2Buffer(), "doc", {
          runner: async () => {
            throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
          },
          platform: "linux"
        })
      ).rejects.toThrow("附件 PDF 转换服务不可用，请联系管理员");

      await expect(
        convertOfficeAttachmentToPdf(validOle2Buffer(), "xls", {
          runner: async () => {
            throw Object.assign(new Error("timeout"), { code: "ETIMEDOUT" });
          },
          platform: "linux"
        })
      ).rejects.toThrow("附件 PDF 转换超时，请稍后重试");

      await expect(
        convertOfficeAttachmentToPdf(validOle2Buffer(), "doc", {
          runner: async () => {
            throw Object.assign(new Error("failed"), { code: 1 });
          },
          platform: "linux"
        })
      ).rejects.toThrow("附件 PDF 转换失败，请稍后重试");

      await expect(
        convertOfficeAttachmentToPdf(validOle2Buffer(), "doc", {
          runner: async () => ({}),
          platform: "linux"
        })
      ).rejects.toThrow("附件 PDF 转换未生成输出文件，请稍后重试");
    });
  });
});
