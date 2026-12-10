import { mkdir, mkdtemp, open, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertContractBodyPdfRuntimeLock,
  cleanupConversionScratchPayloads,
  contractBodyPdfRuntimeLockFingerprint,
  readContractBodyPdfOutput
} from "./contract-body-pdf-converter";

describe("public fixed-budget body PDF output adapter", () => {
  it("reads a small PDF and rejects an owned over-budget sparse file", async () => {
    const directory = await realpath(await mkdtemp(join(tmpdir(), "jg-task10-output-budget-")));
    try {
      const normal = join(directory, "small.pdf"), sparse = join(directory, "over-budget.pdf");
      const bytes = Buffer.from("%PDF-1.7\n%%EOF\n");
      await writeFile(normal, bytes, { flag: "wx", mode: 0o600 });
      const file = await open(sparse, "wx", 0o600);
      try { await file.truncate(100_000_001); } finally { await file.close(); }
      expect(await readContractBodyPdfOutput(normal)).toEqual(bytes);
      await expect(readContractBodyPdfOutput(sparse)).rejects.toThrow("合同正文 PDF 转换失败");
      console.info(`任务10固定输出预算适配器证据：${directory}`);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("cleans bulky conversion scratch payloads while preserving ADR-0005 JSON provenance receipts and logs (#657)", async () => {
    const scratch = await realpath(await mkdtemp(join(tmpdir(), "conversion-cleanup-test-")));
    try {
      for (const dir of ["classes", "home", "tmp"]) {
        await mkdir(join(scratch, dir), { mode: 0o700 });
      }
      await writeFile(join(scratch, "classes", "ContractDocxPdf.class"), Buffer.alloc(1024, 0xca));
      await writeFile(join(scratch, "home", "prefs"), "cached");
      await writeFile(join(scratch, "tmp", "fop.tmp"), Buffer.alloc(2048, 0x01));
      await writeFile(join(scratch, "input.docx"), Buffer.alloc(4096, 0x50));
      await writeFile(join(scratch, "output.pdf"), Buffer.from("%PDF-1.7\npayload"));
      await writeFile(join(scratch, "offline.policy"), "grant {};");
      await writeFile(join(scratch, "body25-scope.xml"), "<bodyLineBoxScope/>");
      await writeFile(join(scratch, "body25-scope-proof.xml"), "<bodyLineBoxProof/>");

      const receipts = {
        "started.json": '{"engine":"docx4j-17.3.5-jdk17"}',
        "completed.json": '{"pdfSha256":"abc"}',
        "failed.json": '{"status":"failed"}',
        "body25-private-diagnostics.json": '{"count":1}',
        "stdout.log": "DOCX4J_CONVERSION_BEGIN\nDOCX4J_CONVERSION_END\n",
        "stderr.log": ""
      };
      for (const [name, content] of Object.entries(receipts)) {
        await writeFile(join(scratch, name), content, { mode: 0o600 });
      }

      await cleanupConversionScratchPayloads(scratch);

      const remaining = (await readdir(scratch)).sort();
      expect(remaining).toEqual(Object.keys(receipts).sort());
      for (const [name, content] of Object.entries(receipts)) {
        expect(await readFile(join(scratch, name), "utf8")).toBe(content);
      }

      // ADR-0005 runtime lock fingerprint & integrity verification remain intact.
      const fingerprint = await contractBodyPdfRuntimeLockFingerprint();
      expect(fingerprint).toMatch(/^[a-f0-9]{64}$/u);
      await expect(assertContractBodyPdfRuntimeLock(fingerprint)).resolves.toBeUndefined();
      await expect(assertContractBodyPdfRuntimeLock("0".repeat(64))).rejects.toThrow("合同正文转换运行环境未就绪");
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
});
