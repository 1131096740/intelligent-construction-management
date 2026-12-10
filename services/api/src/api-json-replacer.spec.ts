import { apiJsonReplacer, configureFastApiJsonSerialization } from "./api-json-replacer";

describe("apiJsonReplacer & fast BigInt JSON serialization", () => {
  it("serializes BigInt values as decimal strings via legacy replacer", () => {
    expect(JSON.stringify({ cents: 123n }, apiJsonReplacer)).toBe('{"cents":"123"}');
  });

  it("enables fast native JSON.stringify for BigInt via BigInt.prototype.toJSON", () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(BigInt.prototype, "toJSON");
    try {
      configureFastApiJsonSerialization();
      expect(JSON.stringify({ cents: 123n, nested: { amount: -456n } })).toBe(
        '{"cents":"123","nested":{"amount":"-456"}}'
      );
      expect(Object.keys(BigInt.prototype)).not.toContain("toJSON");
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(BigInt.prototype, "toJSON", originalDescriptor);
      } else {
        delete (BigInt.prototype as bigint & { toJSON?: unknown }).toJSON;
      }
    }
  });
});
