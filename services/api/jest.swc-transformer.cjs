const swcJest = require("@swc/jest");

const SWC_EXPORT_HELPER =
  /function _export\(target,\s*all\)\s*\{\s*for\s*\(var name in all\)\s*Object\.defineProperty\(target,\s*name,\s*\{\s*enumerable:\s*true,\s*get:\s*Object\.getOwnPropertyDescriptor\(all,\s*name\)\.get\s*\}\);\s*\}/u;

const SWC_SINGLE_EXPORT =
  /Object\.defineProperty\(exports,\s*("[^"]+"),\s*\{\s*enumerable:\s*true,\s*get:\s*function\(\)\s*\{\s*return\s+([^;]+);\s*\}\s*\}\);/gu;

const COMPAT_EXPORT_HELPER = [
  "function _export(target, all) {",
  "  for (const name in all) {",
  "    const getter = Object.getOwnPropertyDescriptor(all, name).get;",
  "    Object.defineProperty(target, name, {",
  "      configurable: true,",
  "      enumerable: true,",
  "      get() {",
  "        try {",
  "          return getter();",
  "        } catch (error) {",
  "          if (error instanceof ReferenceError) return undefined;",
  "          throw error;",
  "        }",
  "      }",
  "    });",
  "  }",
  "}"
].join("\n");

function patchCode(code) {
  return code
    .replace(SWC_EXPORT_HELPER, COMPAT_EXPORT_HELPER)
    .replace(
      SWC_SINGLE_EXPORT,
      'Object.defineProperty(exports, $1, { configurable: true, enumerable: true, get: function() { try { return $2; } catch (error) { if (error instanceof ReferenceError) return undefined; throw error; } } });'
    );
}

function patchExports(transformed) {
  if (typeof transformed === "string") {
    return patchCode(transformed);
  }
  if (transformed && typeof transformed.code === "string") {
    return {
      ...transformed,
      code: patchCode(transformed.code)
    };
  }
  return transformed;
}

module.exports = {
  createTransformer(swcTransformOpts) {
    const inner = swcJest.createTransformer(swcTransformOpts);
    return {
      ...inner,
      process(src, filename, jestOptions) {
        return patchExports(inner.process(src, filename, jestOptions));
      },
      async processAsync(src, filename, jestOptions) {
        return patchExports(await inner.processAsync(src, filename, jestOptions));
      },
      getCacheKey(src, filename, ...rest) {
        return `${inner.getCacheKey(src, filename, ...rest)}:swc-cjs-compat-v2`;
      }
    };
  }
};
