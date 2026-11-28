import { fundedCorrectionState, fundedDiagnosticStage, fundedExceptionCategory, fundedTransactionCommand, safeFundedDiagnostic } from "./issue400-funded-diagnostic";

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
