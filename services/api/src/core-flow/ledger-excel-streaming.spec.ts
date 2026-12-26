import { ServiceUnavailableException } from "@nestjs/common";
import * as ExcelJS from "exceljs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { ConcurrencyGate } from "../common/concurrency-gate";
import {
  createRequestAbortSignal,
  excelExportConcurrencyGate,
  LEDGER_DATE_FORMAT,
  LEDGER_DEFAULT_FONT_NAME,
  streamLedgerWorkbook,
  type LedgerExcelColumn
} from "./ledger-excel";
import { FundFlowController } from "../fund-flow/fund-flow.controller";
import { FundFlowService } from "../fund-flow/fund-flow.service";

async function collectStream(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

describe("Wave 3A (#663): True streaming Excel exports (WorkbookWriter + ConcurrencyGate + #673 safety)", () => {
  it("streams multi-sheet workbooks with OWASP formula escaping, real negative numeric currency, dates, and exact high-precision BigInt totals", async () => {
    async function* asyncRows() {
      yield {
        code: "=HYPERLINK(\"http://evil.example\")",
        note: "\t+SUM(A1:A2)",
        amount: "-50.00",
        highPrec: "1234567890123456.7890",
        occurredAt: "2026-12-10T01:02:03.000Z"
      };
      yield {
        code: "@cmd|' /C calc'!A0",
        note: "\r-2+3",
        amount: "150.25",
        highPrec: "-0.0001",
        occurredAt: "2026-12-10T02:03:04.000Z"
      };
      yield {
        code: "正常编号-003",
        note: "正常备注",
        amount: "待确定",
        highPrec: null,
        occurredAt: null
      };
    }

    const columns: LedgerExcelColumn<Record<string, unknown>>[] = [
      { header: "编号", key: "code", width: 20 },
      { header: "备注", key: "note", width: 20 },
      { header: "金额（元）", key: "amount", kind: "number", numFmt: "#,##0.00", total: "sum" },
      { header: "高精度金额（元）", key: "highPrec", kind: "number", total: "sum" },
      { header: "日期", key: "occurredAt", kind: "date" }
    ];

    const streamed = await streamLedgerWorkbook({
      sheets: [
        {
          sheetName: "资金台账",
          columns,
          rows: asyncRows(),
          totals: { label: "合计", note: "不含待确定" },
          print: { landscape: true }
        },
        {
          sheetName: "汇总附表",
          totals: false,
          columns: [
            { header: "项目", key: "name" },
            { header: "余额（元）", key: "balance", kind: "number", numFmt: "#,##0.00" }
          ],
          rows: [{ name: "+恶意项目名", balance: "-1234.56" }]
        }
      ]
    });

    const buffer = await collectStream(streamed.file.getStream());
    const stats = await streamed.done;
    expect(stats.totalRows).toBe(4);

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);

    const mainSheet = workbook.getWorksheet("资金台账")!;
    expect(mainSheet).toBeDefined();
    // OWASP formula injection escaping preserved on text cells
    expect(mainSheet.getRow(2).getCell(1).value).toBe("'=HYPERLINK(\"http://evil.example\")");
    expect(mainSheet.getRow(2).getCell(2).value).toBe("'\t+SUM(A1:A2)");
    expect(mainSheet.getRow(3).getCell(1).value).toBe("'@cmd|' /C calc'!A0");
    // XML 1.0 normalizes CR to LF on readback; leading quote still guards against formula evaluation
    expect(mainSheet.getRow(3).getCell(2).value).toBe("'\n-2+3");
    expect(mainSheet.getRow(4).getCell(1).value).toBe("正常编号-003");

    // Negative currency stays a real Excel number (-50), never string "'-50.00"
    expect(mainSheet.getRow(2).getCell(3).value).toBe(-50);
    expect(mainSheet.getRow(2).getCell(3).numFmt).toBe("#,##0.00");
    expect(mainSheet.getRow(3).getCell(3).value).toBe(150.25);
    expect(mainSheet.getRow(4).getCell(3).value).toBe("待确定");

    // High-precision decimal + exact BigInt sum in totals row (row 5)
    expect(mainSheet.getRow(2).getCell(4).value).toBe("1234567890123456.7890");
    expect(mainSheet.getRow(3).getCell(4).value).toBe(-0.0001);
    expect(mainSheet.getRow(5).getCell(1).value).toBe("合计（不含待确定）");
    expect(mainSheet.getRow(5).getCell(3).value).toBe(100.25);
    expect(mainSheet.getRow(5).getCell(4).value).toBe("1234567890123456.7889");

    // Date cell preserved
    expect(mainSheet.getRow(2).getCell(5).value).toBeInstanceOf(Date);
    expect(mainSheet.getRow(2).getCell(5).numFmt).toBe(LEDGER_DATE_FORMAT);

    // Cross-platform default font and numeric column width buffer preserved in streamed workbooks
    expect(mainSheet.getRow(1).getCell(1).font?.name).toBe(LEDGER_DEFAULT_FONT_NAME);
    expect(mainSheet.getRow(1).getCell(1).font?.bold).toBe(true);
    expect(mainSheet.getRow(2).getCell(1).font?.name).toBe(LEDGER_DEFAULT_FONT_NAME);
    expect(mainSheet.getRow(2).getCell(3).font?.name).toBe(LEDGER_DEFAULT_FONT_NAME);
    expect(mainSheet.getRow(5).getCell(1).font?.name).toBe(LEDGER_DEFAULT_FONT_NAME);
    expect(mainSheet.getRow(5).getCell(3).font?.name).toBe(LEDGER_DEFAULT_FONT_NAME);
    expect(mainSheet.getRow(5).getCell(3).font?.bold).toBe(true);
    expect(mainSheet.getColumn(1).width).toBe(20);
    expect(mainSheet.getColumn(3).width).toBeGreaterThanOrEqual(22);
    expect(mainSheet.getColumn(4).width).toBeGreaterThanOrEqual(22);

    // Second sheet negative currency + formula escape
    const secondSheet = workbook.getWorksheet("汇总附表")!;
    expect(secondSheet.getRow(2).getCell(1).value).toBe("'+恶意项目名");
    expect(secondSheet.getRow(2).getCell(2).value).toBe(-1234.56);
    expect(secondSheet.getRow(2).getCell(2).numFmt).toBe("#,##0.00");
  });

  it("enforces max=2 concurrency cap and releases gate slots cleanly on client abort / disconnect", async () => {
    const gate = new ConcurrencyGate({
      name: "test-excel-export",
      maxConcurrency: 2,
      maxQueueSize: 0,
      busyMessage: "当前表格导出请求较多，请稍后重试"
    });

    let releaseProducer1!: () => void;
    let releaseProducer2!: () => void;
    let yieldedBeforeAbort = 0;

    async function* slowGenerator(blocker: Promise<void>) {
      yield { col: "row-1" };
      yieldedBeforeAbort += 1;
      await blocker;
      yield { col: "row-2" };
    }

    const abort1 = new AbortController();
    const s1 = await streamLedgerWorkbook({
      gate,
      signal: abort1.signal,
      sheets: [
        {
          sheetName: "S1",
          totals: false,
          columns: [{ header: "列", key: "col" }],
          rows: slowGenerator(new Promise<void>((resolve) => { releaseProducer1 = resolve; }))
        }
      ]
    });

    const s2 = await streamLedgerWorkbook({
      gate,
      sheets: [
        {
          sheetName: "S2",
          totals: false,
          columns: [{ header: "列", key: "col" }],
          rows: slowGenerator(new Promise<void>((resolve) => { releaseProducer2 = resolve; }))
        }
      ]
    });

    expect(gate.stats().active).toBe(2);

    // 3rd concurrent export must fail with 503 when maxConcurrency=2 & maxQueueSize=0
    await expect(
      streamLedgerWorkbook({
        gate,
        sheets: [{ sheetName: "S3", totals: false, columns: [{ header: "列", key: "col" }], rows: [] }]
      })
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    // Simulate client disconnect on stream 1
    abort1.abort();
    releaseProducer1();
    await s1.done.catch(() => undefined);
    expect(gate.stats().active).toBe(1);
    expect(yieldedBeforeAbort).toBeGreaterThanOrEqual(1);

    // Complete stream 2 cleanly and verify all slots released back to 0
    releaseProducer2();
    const buf2 = await collectStream(s2.file.getStream());
    await s2.done;
    expect(buf2.length).toBeGreaterThan(0);
    expect(gate.stats().active).toBe(0);
  });

  it("streams 3,000 ledger rows with bounded memory and exact totals readback", async () => {
    const TOTAL_ROWS = 3_000;
    async function* manyRows() {
      for (let i = 1; i <= TOTAL_ROWS; i += 1) {
        yield {
          code: `LS-${String(i).padStart(5, "0")}`,
          amount: i % 2 === 0 ? "100.50" : "-20.25"
        };
      }
    }

    const streamed = await streamLedgerWorkbook({
      sheets: [
        {
          sheetName: "大账本流式测试",
          columns: [
            { header: "流水号", key: "code" },
            { header: "金额（元）", key: "amount", kind: "number", numFmt: "#,##0.00", total: "sum" }
          ],
          rows: manyRows(),
          totals: { label: "合计" }
        }
      ]
    });

    const buffer = await collectStream(streamed.file.getStream());
    const stats = await streamed.done;
    expect(stats.totalRows).toBe(TOTAL_ROWS);

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const sheet = workbook.getWorksheet("大账本流式测试")!;
    // 1 header + 3000 data rows + 1 totals row = 3002
    expect(sheet.rowCount).toBe(TOTAL_ROWS + 2);
    // 1500 * 100.50 + 1500 * (-20.25) = 1500 * 80.25 = 120375
    expect(sheet.getRow(TOTAL_ROWS + 2).getCell(2).value).toBe(120375);
  });

  it("streams FundFlowController.export() via batched SQL cursor with audit logging and exact values", async () => {
    const sqlRows = [
      {
        factId: "f-2",
        impactId: "i-2",
        projectId: "p-1",
        projectCode: "XM-1",
        projectName: "测试工程",
        occurredAt: new Date("2026-12-10T02:00:00.000Z"),
        holderKind: "participating_company",
        holderId: "co-1",
        affiliateNameSnapshot: "施工企业",
        subjectSnapshot: { actualPayer: { id: "co-1", name: "=EVIL公司" } },
        direction: "out" as const,
        flowType: "payment" as const,
        amountCents: "5000",
        balanceAfterCents: "-5000",
        sourceType: "payment_execution",
        sourceBusinessCode: "FK-001",
        description: "+公式说明"
      }
    ];

    const prisma = {
      $transaction: jest.fn((work: (tx: unknown) => Promise<unknown>) => work({})),
      operatingFact: { aggregate: jest.fn() },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ rowCount: 1 }])
        .mockResolvedValueOnce(sqlRows)
    };
    const visibility = {
      visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(["p-1"]),
      effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(new Map([["p-1", ["finance_director"]]]))
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };

    const service = new FundFlowService(prisma as never, visibility as never, audit as never);
    const controller = new FundFlowController(service);
    const headers: Record<string, string> = {};
    const file = await controller.export(
      { id: "u-1", name: "财务", phone: "13800000000" },
      { projectId: "p-1" },
      { set: (h) => Object.assign(headers, h) }
    );

    expect(headers["Content-Type"]).toContain("spreadsheetml.sheet");
    expect(audit.record).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        actorUserId: "u-1",
        action: "fund_flow.export",
        metadata: expect.objectContaining({ rowCount: 1 })
      })
    );

    const buffer = await collectStream(file.getStream());
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const sheet = workbook.getWorksheet("资金流水")!;
    expect(sheet.getRow(2).getCell(4).value).toBe("'=EVIL公司");
    expect(sheet.getRow(2).getCell(7).value).toBe(50);
    expect(sheet.getRow(2).getCell(8).value).toBe(-50);
    expect(sheet.getRow(2).getCell(8).numFmt).toBe("#,##0.00");
    expect(sheet.getRow(2).getCell(11).value).toBe("'+公式说明");
    // Preserves #674 dynamic Excel watermark metadata + print header/footer on streamed workbooks
    // without mutating data-sheet rowCount!
    expect(workbook.description).toContain("内部经营机密，严禁外传");
    expect(sheet.headerFooter.oddHeader).toContain("内部经营机密，严禁外传");
    expect(sheet.headerFooter.oddFooter).toContain("内部经营机密，严禁外传");
    expect(sheet.rowCount).toBe(3); // header + 1 data row + 1 totals row
  });

  it("does NOT false-abort healthy Node 20 GET requests whose req emits close with req.complete=true", async () => {
    const gate = new ConcurrencyGate({
      name: "test-http-get-streaming",
      maxConcurrency: 2,
      maxQueueSize: 4,
      queueTimeoutMs: 5_000,
      busyMessage: "导出繁忙"
    });
    let abortedObserved = false;

    const server = http.createServer((req, res) => {
      // Simulate Express draining GET request before async handler streams response
      req.resume();
      void (async () => {
        const { signal, abort, dispose } = createRequestAbortSignal(req, res);
        signal.addEventListener("abort", () => {
          abortedObserved = true;
        });
        try {
          // Wait one tick so Node 20 fires req "close" with req.complete === true
          await new Promise((resolve) => setTimeout(resolve, 15));
          const streamed = await streamLedgerWorkbook({
            gate,
            signal,
            sheets: [
              {
                sheetName: "GET流式验证",
                columns: [
                  { header: "名称", key: "name" },
                  { header: "金额", key: "amount", kind: "number", numFmt: "#,##0.00", total: "sum" }
                ],
                rows: (async function* () {
                  yield { name: "=SUM(A1)", amount: -50 };
                  await new Promise((resolve) => setTimeout(resolve, 10));
                  yield { name: "正常项目", amount: 150.25 };
                })()
              }
            ]
          });
          void streamed.done.finally(dispose);
          res.statusCode = 200;
          streamed.stream.pipe(res);
        } catch {
          abort();
          dispose();
          if (!res.headersSent) res.statusCode = 500;
          res.end();
        }
      })();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    try {
      const body = await new Promise<Buffer>((resolve, reject) => {
        http
          .get(`http://127.0.0.1:${port}/export`, { agent: false }, (resp) => {
            const chunks: Buffer[] = [];
            resp.on("data", (chunk: Buffer) => chunks.push(chunk));
            resp.on("end", () => resolve(Buffer.concat(chunks)));
            resp.on("error", reject);
          })
          .on("error", reject);
      });

      expect(abortedObserved).toBe(false);
      expect(gate.stats().active).toBe(0);

      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(body as unknown as Parameters<typeof wb.xlsx.load>[0]);
      const ws = wb.getWorksheet("GET流式验证")!;
      expect(ws.getRow(2).getCell(1).value).toBe("'=SUM(A1)");
      expect(ws.getRow(2).getCell(2).value).toBe(-50);
      expect(ws.getRow(3).getCell(2).value).toBe(150.25);
      expect(ws.getRow(4).getCell(2).value).toBe(100.25);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("releases concurrency gate slot immediately when controller catch calls abort() after stream start", async () => {
    const gate = new ConcurrencyGate({
      name: "test-controller-catch-abort",
      maxConcurrency: 1,
      maxQueueSize: 1,
      queueTimeoutMs: 2_000,
      busyMessage: "导出繁忙"
    });
    const { signal, abort, dispose } = createRequestAbortSignal(undefined, undefined);
    const streamed = await streamLedgerWorkbook({
      gate,
      signal,
      sheets: [
        {
          sheetName: "异常释放",
          columns: [{ header: "项", key: "item" }],
          rows: (async function* () {
            for (let i = 0; i < 10_000; i += 1) {
              await new Promise((resolve) => setTimeout(resolve, 10));
              yield { item: `row-${i}` };
            }
          })()
        }
      ]
    });
    expect(gate.stats().active).toBe(1);
    abort();
    dispose();
    await streamed.done.catch(() => undefined);
    expect(gate.stats().active).toBe(0);
  });

  it("produces ZERO unhandledRejection events and releases gate + snapshot tx when a mid-stream DB error occurs in FundFlowController.export", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    let txExited = false;
    const txQueryRaw = jest
      .fn()
      .mockResolvedValueOnce([{ rowCount: 10 }])
      .mockRejectedValueOnce(new Error("simulated mid-stream DB failure"));

    const prisma = {
      $transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>) => {
        try {
          return await work({
            $executeRawUnsafe: jest.fn().mockResolvedValue(0),
            $queryRaw: txQueryRaw
          });
        } finally {
          txExited = true;
        }
      }),
      operatingFact: { aggregate: jest.fn() },
      $queryRaw: txQueryRaw
    };
    const visibility = {
      visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(["p-1"]),
      effectiveRoleKeysByProjectInTransaction: jest
        .fn()
        .mockResolvedValue(new Map([["p-1", ["finance_director"]]]))
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };

    const service = new FundFlowService(prisma as never, visibility as never, audit as never);
    const controller = new FundFlowController(service);

    try {
      const file = await controller.export(
        { id: "u-1", name: "财务", phone: "13800000000" },
        { projectId: "p-1" },
        { set: jest.fn() }
      );

      // Consume the stream (which receives the mid-stream error)
      await expect(collectStream(file.getStream())).rejects.toThrow(
        "simulated mid-stream DB failure"
      );

      // Flush macrotask & microtask queues so Node would fire any UnhandledPromiseRejection
      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(unhandled).toEqual([]);
      expect(txExited).toBe(true);
      expect(excelExportConcurrencyGate.stats().active).toBe(0);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
