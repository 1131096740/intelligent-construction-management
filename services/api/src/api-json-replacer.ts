export function apiJsonReplacer(_key: string, value: unknown) {
  return typeof value === "bigint" ? value.toString() : value;
}

/**
 * Installs a non-enumerable `BigInt.prototype.toJSON` so Express uses V8's fast C++
 * `JSON.stringify` path instead of invoking a JS `json replacer` callback on every single key
 * in every JSON response, while keeping identical decimal-string serialization for BigInt values.
 */
export function configureFastApiJsonSerialization(): void {
  const proto = BigInt.prototype as bigint & { toJSON?: (this: bigint) => string };
  if (typeof proto.toJSON === "function") {
    return;
  }
  Object.defineProperty(BigInt.prototype, "toJSON", {
    value(this: bigint) {
      return this.toString();
    },
    configurable: true,
    writable: true,
    enumerable: false
  });
}
