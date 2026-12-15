import { ServiceUnavailableException } from "@nestjs/common";
import { writeFile } from "node:fs/promises";
import * as path from "node:path";
import PizZip from "pizzip";
import {
  HEAVY_CONVERSION_BUSY_MESSAGE,
  heavyDocumentConversionGate,
  withHeavyDocumentConversionGate
} from "./heavy-conversion-gate";
import {
  convertDocxToPdf,
  convertOfficeAttachmentToPdf,
  convertXlsxToPdf,
  type ExecFileRunner
} from "./libreoffice-converter";

function minimalDocxBuffer(): Buffer {
  const zip = new PizZip();
  zip.file(
    "word/document.xml",
    '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>docx</w:t></w:r></w:p></w:body></w:document>'
  );
  return zip.generate({ type: "nodebuffer", compression: "DEFLATE" });
}

function minimalXlsxBuffer(): Buffer {
  const zip = new PizZip();
  zip.file(
    "xl/workbook.xml",
    '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets/></workbook>'
  );
  return zip.generate({ type: "nodebuffer", compression: "DEFLATE" });
}

describe("Global heavy document conversion concurrency gate (docx4j + LibreOffice max=1)", () => {
  afterEach(() => {
    heavyDocumentConversionGate.configure({
      maxConcurrency: 1,
      maxQueueSize: 8,
      queueTimeoutMs: 60_000,
      busyMessage: HEAVY_CONVERSION_BUSY_MESSAGE
    });
  });

  it("serializes concurrent LibreOffice and docx4j conversions to max=1 across the process", async () => {
    let active = 0;
    let peakActive = 0;
    const timeline: string[] = [];

    const makeRunner = (label: string): ExecFileRunner => async (_command, args) => {
      active += 1;
      peakActive = Math.max(peakActive, active);
      timeline.push(`start:${label}`);
      await new Promise((r) => setTimeout(r, 25));
      await writeFile(path.join(args[5], "input.pdf"), Buffer.from(`%PDF-${label}`));
      timeline.push(`end:${label}`);
      active -= 1;
      return {};
    };

    const pDocx = convertDocxToPdf(minimalDocxBuffer(), [], {
      runner: makeRunner("lo-docx"),
      platform: "darwin"
    });
    const pDocx4j = withHeavyDocumentConversionGate(async () => {
      active += 1;
      peakActive = Math.max(peakActive, active);
      timeline.push("start:docx4j");
      await new Promise((r) => setTimeout(r, 25));
      timeline.push("end:docx4j");
      active -= 1;
      return Buffer.from("%PDF-docx4j");
    });
    const pXlsx = convertXlsxToPdf(minimalXlsxBuffer(), {
      runner: makeRunner("lo-xlsx"),
      platform: "darwin"
    });
    const legacyDoc = Buffer.concat([
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      Buffer.from("doc-body")
    ]);
    const pAttachDoc = convertOfficeAttachmentToPdf(legacyDoc, "doc", {
      runner: makeRunner("lo-attach-doc"),
      platform: "darwin"
    });

    const [r1, r2, r3, r4] = await Promise.all([pDocx, pDocx4j, pXlsx, pAttachDoc]);
    expect(r1).toEqual(Buffer.from("%PDF-lo-docx"));
    expect(r2).toEqual(Buffer.from("%PDF-docx4j"));
    expect(r3).toEqual(Buffer.from("%PDF-lo-xlsx"));
    expect(r4).toEqual(Buffer.from("%PDF-lo-attach-doc"));
    expect(peakActive).toBe(1);
    expect(timeline).toHaveLength(8);
    // Every conversion must complete before the next begins (zero interleaving).
    for (let i = 0; i < timeline.length; i += 2) {
      const label = timeline[i].replace(/^start:/u, "");
      expect(timeline[i]).toBe(`start:${label}`);
      expect(timeline[i + 1]).toBe(`end:${label}`);
    }
  });

  it("fails fast with HTTP 503 and plain-Chinese retry message when queue times out or overflows", async () => {
    heavyDocumentConversionGate.configure({
      maxConcurrency: 1,
      maxQueueSize: 1,
      queueTimeoutMs: 40
    });

    let releaseHolder!: () => void;
    const holderDone = new Promise<void>((resolve) => {
      releaseHolder = resolve;
    });

    const holder = withHeavyDocumentConversionGate(async () => {
      await holderDone;
      return "held";
    });

    // 1st waiter enters queue, will time out at 40ms
    const timedOutWaiter = convertXlsxToPdf(minimalXlsxBuffer(), {
      runner: async () => ({}),
      platform: "darwin"
    });

    // 2nd waiter immediately overflows maxQueueSize=1 with 503
    const overflowError = await convertDocxToPdf(minimalDocxBuffer(), [], {
      runner: async () => ({}),
      platform: "darwin"
    }).catch((err: unknown) => err);
    expect(overflowError).toBeInstanceOf(ServiceUnavailableException);
    expect((overflowError as ServiceUnavailableException).getStatus()).toBe(503);
    expect((overflowError as ServiceUnavailableException).message).toBe(HEAVY_CONVERSION_BUSY_MESSAGE);

    // 1st waiter times out with 503
    const timeoutError = await timedOutWaiter.catch((err: unknown) => err);
    expect(timeoutError).toBeInstanceOf(ServiceUnavailableException);
    expect((timeoutError as ServiceUnavailableException).getStatus()).toBe(503);
    expect((timeoutError as ServiceUnavailableException).message).toBe(HEAVY_CONVERSION_BUSY_MESSAGE);

    releaseHolder();
    await expect(holder).resolves.toBe("held");
    expect(heavyDocumentConversionGate.stats()).toMatchObject({ active: 0, queued: 0 });
  });
});
