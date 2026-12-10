import {
  computePol219AssignedWageExclusionSet,
  strictJcs
} from "./assigned-wage-exclusion-fingerprint";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const SHA_C = "c".repeat(64);
const SHA_D = "d".repeat(64);

describe("assigned-wage-exclusion-fingerprint", () => {
  it("serializes plain objects deterministically and rejects non-JSON values", () => {
    expect(strictJcs({ b: 2, a: [true, null, "x"] })).toBe('{"a":[true,null,"x"],"b":2}');
    expect(() => strictJcs({ value: -0 })).toThrow("POL219 JCS");
    expect(() => strictJcs({ value: undefined })).toThrow("POL219 JCS");
    expect(() => strictJcs({ value: Number.NaN })).toThrow("POL219 JCS");
  });

  it("canonicalizes assigned wage exclusion sets regardless of input order and rejects duplicates", () => {
    const first = {
      authorityVersionId: "authority-1",
      lineId: "line-1",
      lineFingerprint: SHA_A,
      fileObjectId: "file-1",
      contentSha256: SHA_B,
      evidenceCoordinate: {
        sourceObjectSha256: SHA_B,
        worksheetName: "Sheet1",
        rowNumber: "2",
        columnNumber: null,
        normalizedRowSha256: SHA_C
      }
    };
    const second = {
      authorityVersionId: "authority-2",
      lineId: "line-2",
      lineFingerprint: SHA_D,
      fileObjectId: "file-2",
      contentSha256: SHA_C,
      evidenceCoordinate: {
        sourceObjectSha256: SHA_C,
        worksheetName: null,
        rowNumber: null,
        columnNumber: null,
        normalizedRowSha256: SHA_A
      }
    };

    const forward = computePol219AssignedWageExclusionSet([first, second]);
    const reversed = computePol219AssignedWageExclusionSet([second, first]);
    expect(forward.fingerprint).toBe(reversed.fingerprint);
    expect(forward.payload).toEqual(reversed.payload);

    expect(() => computePol219AssignedWageExclusionSet([first, first])).toThrow(
      "POL219 set 存在完全重复元素"
    );
  });
});
