import * as fs from "node:fs";
import * as path from "node:path";
import * as ts from "typescript";

const API_ROOT = path.resolve(__dirname, "../..");
const SRC_ROOT = path.join(API_ROOT, "src");
const BUILD_TSCONFIG = path.join(API_ROOT, "tsconfig.build.json");

const FORBIDDEN_DIST_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "unit spec", regex: /\.spec\.ts$/u },
  { label: "e2e spec", regex: /\.e2e-spec\.ts$/u },
  { label: "test-support helper", regex: /\.test-support\.ts$/u },
  { label: "test oracle", regex: /\.oracle\.ts$/u },
  { label: "prepared pg harness", regex: /\.prepared\.ts$/u },
  { label: "acceptance harness", regex: /(?:\.|-)acceptance\.ts$/u },
  { label: "test fixture", regex: /(?:\.|-)fixture\.ts$/u },
  { label: "test cases bundle", regex: /\.cases\.ts$/u },
  { label: "testing directory", regex: /(?:^|\/)testing\//u },
  { label: "fixtures directory", regex: /(?:^|\/)fixtures\//u },
  { label: "task12/task16 test harness", regex: /^database\/(?:issue400-funded-diagnostic|registered-payment-ledger-competition-observer|registered-payment-postgres\.|registered-payment-public-cash-|task12-con18-|task12-default-document-scope|task12-first-|task12-generated-|task12-local-lifecycle-|task16-browser-|task16-real-browser-|task16-registered-application\.module|task16-revocation-application\.module|task16-shared-)/u }
];

const REQUIRED_RUNTIME_FILES = [
  "main.ts",
  "app.module.ts",
  "database/database.module.ts",
  "database/prisma.service.ts",
  "database/core-flow-seed-data.ts",
  "database/seed-auth-runtime.ts",
  "database/money-bigint-live-verification.ts"
];

function resolveRelativeSourceImport(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [
    `${base}.ts`,
    path.join(base, "index.ts"),
    base
  ];
  if (specifier.endsWith(".js")) {
    candidates.unshift(`${base.slice(0, -3)}.ts`);
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile() && candidate.endsWith(".ts")) {
      return candidate;
    }
  }
  return null;
}

describe("Production dist build purity (tsconfig.build.json)", () => {
  it("excludes all test fixtures, oracles, synthetic DBs, and harnesses directly and transitively", () => {
    const readResult = ts.readConfigFile(BUILD_TSCONFIG, ts.sys.readFile);
    expect(readResult.error).toBeUndefined();

    const parsed = ts.parseJsonConfigFileContent(
      readResult.config,
      ts.sys,
      API_ROOT,
      undefined,
      BUILD_TSCONFIG
    );
    expect(parsed.errors).toEqual([]);

    const rootRelatives = new Set(
      parsed.fileNames
        .filter((file) => file.startsWith(SRC_ROOT + path.sep))
        .map((file) => path.relative(SRC_ROOT, file).split(path.sep).join("/"))
    );

    for (const required of REQUIRED_RUNTIME_FILES) {
      expect(rootRelatives.has(required)).toBe(true);
    }

    // Walk transitive static/dynamic imports from all production roots to catch indirect leaks
    // (for example, an unexcluded helper importing a *.test-support.ts file).
    const visited = new Set<string>(parsed.fileNames);
    const queue = [...parsed.fileNames];
    const leakTraces: string[] = [];

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (!current.startsWith(SRC_ROOT + path.sep) || !fs.existsSync(current)) continue;
      const content = fs.readFileSync(current, "utf8");
      const info = ts.preProcessFile(content, true, true);
      const currentRel = path.relative(SRC_ROOT, current).split(path.sep).join("/");

      for (const imp of info.importedFiles) {
        const resolved = resolveRelativeSourceImport(current, imp.fileName);
        if (!resolved || !resolved.startsWith(SRC_ROOT + path.sep)) continue;
        const targetRel = path.relative(SRC_ROOT, resolved).split(path.sep).join("/");
        const matched = FORBIDDEN_DIST_PATTERNS.find((rule) => rule.regex.test(targetRel));
        if (matched) {
          leakTraces.push(`${currentRel} -> ${targetRel} (${matched.label})`);
        }
        if (!visited.has(resolved)) {
          visited.add(resolved);
          queue.push(resolved);
        }
      }
    }

    const forbiddenRoots: string[] = [];
    for (const rel of rootRelatives) {
      const matched = FORBIDDEN_DIST_PATTERNS.find((rule) => rule.regex.test(rel));
      if (matched) {
        forbiddenRoots.push(`${rel} (${matched.label})`);
      }
    }

    expect(forbiddenRoots).toEqual([]);
    expect(leakTraces).toEqual([]);
  });
});
