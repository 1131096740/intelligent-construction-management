import { Prisma } from "@prisma/client";
import { fundedCorrectionState, fundedDiagnosticStage, fundedExceptionCategory, fundedTransactionCommand, fundedTransactionStatus, safeFundedDiagnostic, withFundedConfirmationBarrier } from "./issue400-funded-diagnostic";

it("releases two independent lock calls only after both reach the confirmation barrier", async () => {
  let arrivals = 0, executed = 0;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const onLock = async () => { if (++arrivals === 2) release(); await barrier; };
  const make = () => withFundedConfirmationBarrier({ $queryRaw: async (query: unknown) => { void query; executed++; return []; } }, onLock);
  const sql = Prisma.sql`SELECT "id" FROM "PaymentExecutionCorrection" WHERE "id" = ${"synthetic"} FOR UPDATE`;
  await Promise.all([make().$queryRaw(sql), make().$queryRaw(sql)]);
  expect({ arrivals, executed }).toEqual({ arrivals: 2, executed: 2 });
});

// eslint-disable-next-line @typescript-eslint/no-var-requires
const classifyServerLog: (text: string) => { sourceCapacity: number; accountCapacity: number } = require("../../prisma/issue400-funded-server-log.cjs");

it("emits only fixed transaction states and counts from the server log", () => {
  expect(["committed", "aborted", "in progress", "private xid"].map(fundedTransactionStatus))
    .toEqual(["committed", "aborted", "in_progress", "unknown"]);
  const result = classifyServerLog("NATIVE_TASK16 [42] ERROR:  registered payment exceeds its unambiguous source capacity\nprivate SQL and params\nNATIVE_TASK16 [71] ERROR:  registered payment exceeds the confirmed account capacity");
  expect(result).toEqual({ sourceCapacity: 1, accountCapacity: 1 });
  expect(JSON.stringify(result)).not.toMatch(/private|42|71/u);
});

it("retains only transaction command labels and never echoes SQL or error details", () => {
  const inputs = ["BEGIN", "BEGIN ISOLATION LEVEL SERIALIZABLE", "COMMIT;", "ROLLBACK", "SELECT 'private value'", "BEGIN; SELECT 'private value'", "COMMIT -- private"];
  const labels = inputs.map(fundedTransactionCommand);
  expect(labels).toEqual(["BEGIN", "BEGIN", "COMMIT", "ROLLBACK", undefined, undefined, undefined]);
  expect(JSON.stringify(labels)).not.toContain("private");
  expect(fundedExceptionCategory(new Error("private value"))).toBe("OTHER");
});

it("classifies absent, pending and confirmed corrections without disclosing a record", () => {
  expect([null, { status: "pending_confirm" }, { status: "confirmed" }, { status: "unknown" }].map(fundedCorrectionState))
    .toEqual(["missing", "pending", "confirmed", "other"]);
});

it("uses the correct synthetic ledger expectation and predecessor applicability for each correction", () => {
  expect(fundedDiagnosticStage("6000")).toEqual({ expectedLedger: "140.0000", comparePrevious: false });
  expect(fundedDiagnosticStage("8000")).toEqual({ expectedLedger: "120.0000", comparePrevious: true });
  expect(() => fundedDiagnosticStage("7000")).toThrow();
});

it("reports a diagnostic query failure without replacing the balance assertion", async () => {
  const result = await safeFundedDiagnostic(async () => { throw new Error("private database detail"); });
  expect(result).toEqual({ diagnosticQueryFailed: true });
  expect(JSON.stringify(result)).not.toContain("private database detail");
  const run = async () => {
    await safeFundedDiagnostic(async () => { throw new Error("private database detail"); });
    expect("40.0000").toBe("20.0000");
  };
  await expect(run()).rejects.toThrow(/20\.0000/u);
});

it("classifies a probe disconnect failure without exposing it or replacing the balance assertion", async () => {
  const disconnect = async () => { throw new Error("private connection detail"); };
  const result = await safeFundedDiagnostic(disconnect);
  expect(result).toEqual({ diagnosticQueryFailed: true });
  expect(JSON.stringify(result)).not.toContain("private connection detail");
  const run = async () => {
    await safeFundedDiagnostic(disconnect);
    expect("40.0000").toBe("20.0000");
  };
  await expect(run()).rejects.toThrow(/20\.0000/u);
});
