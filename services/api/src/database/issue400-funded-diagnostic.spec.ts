import { safeFundedDiagnostic } from "./issue400-funded-diagnostic";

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
