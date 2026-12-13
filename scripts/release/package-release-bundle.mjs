#!/usr/bin/env node
/**
 * 建工智管 · 脱机构建与校验发布包打包器（Issue #664 / Wave 3B）
 *
 * 将已构建的 @jiangkong/shared-domain、@jiangkong/api（裁剪 .d.ts 与开发依赖）、
 * @jiangkong/web-admin（含 .gz/.br 预压缩产物）、deploy/ IaC 脚本、
 * release-manifest.json 与 SHA256SUMS 打包为单个可复现的 .tar.gz 发布包，
 * 彻底停止在 3.6 GiB 生产主机上运行 pnpm install / nest build / vite build。
 *
 * 用法：
 *   node scripts/release/package-release-bundle.mjs [options]
 *   --dry-run            仅规划并输出 JSON 摘要，不写入磁盘产物
 *   --skip-build         跳过 shared-domain / prisma generate / api / web-admin 构建步骤
 *   --skip-prod-deps     跳过 pnpm deploy --prod（仅用于快速本地冒烟/测试）
 *   --allow-dirty        允许工作树存在未提交改动（默认非 dry-run 模式拒绝脏工作树）
 *   --out-dir <dir>      输出目录（默认 dist/release-bundles）
 *   --release-id <id>    自定义发布号（默认 <YYYYMMDDTHHMMSSZ>-<shortSha>）
 *   --repo-root <dir>    仓库根目录（默认自动定位脚本上两级目录）
 *   --help, -h           显示帮助
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const RUNTIME_GRANT_SQL_FILES = [
  "contract-bank-verification-runtime-grants.sql",
  "employee-onboarding-runtime-grants.sql",
  "general-procurement-runtime-grants.sql",
  "operating-ledger-v2-runtime-grants.sql"
];

const RUNTIME_PRISMA_CJS_FILES = [
  "task12-document-context.cjs",
  "task12-official-document-child.cjs",
  "task12-official-document-fidelity.cjs",
  "task12-official-document-profile.cjs",
  "task12-official-document-profiles.cjs",
  "task12-official-document-registry.cjs"
];

const OPS_HELPER_FILES = [
  "grant-project-participating-company-fence-runtime-role.sh",
  "operating-ledger-owner-psql.sh",
  "private-libpq-service.mjs",
  "verify-operating-ledger-runtime-role.sh"
];

function asciiCompare(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

const HELP_TEXT = `建工智管 · 脱机构建发布包打包器 (Issue #664)

用法:
  node scripts/release/package-release-bundle.mjs [options]

选项:
  --dry-run            仅规划并校验仓库状态与产物结构，不写盘
  --skip-build         跳过构建命令，直接校验/打包现有构建产物
  --skip-prod-deps     跳过 pnpm --prod deploy 生产依赖裁剪（用于快速测试）
  --allow-dirty        允许未提交的工作树改动（正式发布请保持干净工作树）
  --out-dir <path>     产物输出目录（默认: dist/release-bundles）
  --release-id <id>    覆盖默认发布号（格式: ^[A-Za-z0-9._-]+$）
  --repo-root <path>   指定仓库根目录（默认自动探测）
  --help, -h           显示此帮助
`;

export function parseArgs(argv) {
  const options = {
    dryRun: false,
    skipBuild: false,
    skipProdDeps: false,
    allowDirty: false,
    outDir: null,
    releaseId: null,
    repoRoot: DEFAULT_REPO_ROOT,
    help: false
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const nextValue = () => {
      index += 1;
      if (index >= argv.length) {
        throw new Error(`参数 ${arg} 缺少取值`);
      }
      return argv[index];
    };

    switch (arg) {
      case "--dry-run":
        options.dryRun = true;
        break;
      case "--skip-build":
        options.skipBuild = true;
        break;
      case "--skip-prod-deps":
        options.skipProdDeps = true;
        break;
      case "--allow-dirty":
        options.allowDirty = true;
        break;
      case "--out-dir":
        options.outDir = nextValue();
        break;
      case "--release-id":
        options.releaseId = nextValue();
        break;
      case "--repo-root":
        options.repoRoot = resolve(nextValue());
        break;
      case "--help":
      case "-h":
        options.help = true;
        break;
      default:
        throw new Error(`不支持的参数: ${arg}`);
    }
  }

  if (options.releaseId && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/u.test(options.releaseId)) {
    throw new Error(`release-id 格式非法: ${options.releaseId}`);
  }

  return options;
}

export function shouldExcludeApiDistFile(relativePath) {
  const normalized = relativePath.replaceAll("\\", "/");
  return (
    normalized.endsWith(".d.ts") ||
    normalized.endsWith(".d.ts.map") ||
    normalized.endsWith(".d.cts") ||
    normalized.endsWith(".d.mts") ||
    normalized.endsWith(".tsbuildinfo")
  );
}

const EXCLUDED_API_SCRIPT_BASENAMES = new Set([
  "create-trial-users.cjs",
  "execute-test-business-zeroing.cjs",
  "inspect-test-business-zeroing.cjs",
  "verify-test-business-zeroing.cjs"
]);

export function shouldExcludeApiScriptFile(relativePath) {
  const normalized = relativePath.replaceAll("\\", "/");
  const segments = normalized.split("/");
  const baseName = segments.at(-1) ?? "";
  if (segments.includes("fixtures")) return true;
  if (EXCLUDED_API_SCRIPT_BASENAMES.has(baseName)) return true;
  if (/^(?:create-trial-|seed-).+\.(?:c?js|mjs)$/u.test(baseName)) return true;
  return (
    normalized.endsWith(".test.cjs") ||
    normalized.endsWith(".test.mjs") ||
    normalized.endsWith(".self-test.cjs") ||
    normalized.endsWith(".d.cts") ||
    normalized.endsWith(".d.ts")
  );
}

export function runCommandChecked(command, args, { cwd, env = process.env, capture = false } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    // Keep package-release-bundle.mjs stdout strictly pure JSON by routing child build logs to stderr
    stdio: capture ? ["ignore", "pipe", "pipe"] : ["ignore", "pipe", "inherit"]
  });
  if (!capture && result.stdout) {
    process.stderr.write(result.stdout);
  }
  if (result.error) {
    throw new Error(`执行命令失败 (${command} ${args.join(" ")}): ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = capture ? (result.stderr || result.stdout || "").trim() : `exit=${result.status}`;
    throw new Error(`命令执行返回非零 (${command} ${args.join(" ")}): ${detail}`);
  }
  return capture ? result.stdout.trim() : "";
}

export function readGitMetadata(repoRoot) {
  const gitSha = runCommandChecked("git", ["rev-parse", "HEAD"], { cwd: repoRoot, capture: true });
  const shortSha = gitSha.slice(0, 12);
  const statusOutput = runCommandChecked(
    "git",
    ["status", "--porcelain", "--untracked-files=normal"],
    { cwd: repoRoot, capture: true }
  );
  let branch = "detached";
  try {
    branch = runCommandChecked("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: repoRoot,
      capture: true
    });
  } catch {
    branch = "detached";
  }
  return {
    gitSha,
    shortSha,
    branch,
    workingTreeClean: statusOutput.length === 0
  };
}

export function countMigrations(repoRoot) {
  const migrationsDir = join(repoRoot, "services", "api", "prisma", "migrations");
  if (!existsSync(migrationsDir)) {
    throw new Error(`未找到 Prisma 迁移目录: ${migrationsDir}`);
  }
  const entries = readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => existsSync(join(migrationsDir, name, "migration.sql")))
    .sort(asciiCompare);
  return {
    count: entries.length,
    latestMigration: entries.at(-1) ?? null
  };
}

export function collectFilesRecursively(rootDir, { filter = null } = {}) {
  const files = [];
  if (!existsSync(rootDir)) return files;

  function walk(currentDir) {
    const entries = readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
      asciiCompare(a.name, b.name)
    );
    for (const entry of entries) {
      const fullPath = join(currentDir, entry.name);
      const relPath = relative(rootDir, fullPath).replaceAll("\\", "/");
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        if (!filter || filter(relPath, fullPath)) {
          files.push(relPath);
        }
      }
    }
  }

  walk(rootDir);
  return files;
}

export function formatReleaseTimestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return [
    date.getUTCFullYear(),
    pad(date.getUTCMonth() + 1),
    pad(date.getUTCDate()),
    "T",
    pad(date.getUTCHours()),
    pad(date.getUTCMinutes()),
    pad(date.getUTCSeconds()),
    "Z"
  ].join("");
}

async function sha256File(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

function copyFilteredTree(sourceDir, targetDir, excludePredicate) {
  let copiedCount = 0;
  let excludedCount = 0;
  let excludedDtsCount = 0;

  function walk(currentSource, currentTarget) {
    mkdirSync(currentTarget, { recursive: true });
    const entries = readdirSync(currentSource, { withFileTypes: true }).sort((a, b) =>
      asciiCompare(a.name, b.name)
    );
    for (const entry of entries) {
      const sourcePath = join(currentSource, entry.name);
      const targetPath = join(currentTarget, entry.name);
      const relPath = relative(sourceDir, sourcePath).replaceAll("\\", "/");
      if (entry.isDirectory()) {
        if (excludePredicate && excludePredicate(relPath, true)) {
          excludedCount += 1;
          continue;
        }
        walk(sourcePath, targetPath);
      } else if (entry.isFile()) {
        if (excludePredicate && excludePredicate(relPath, false)) {
          excludedCount += 1;
          if (relPath.endsWith(".d.ts") || relPath.endsWith(".d.ts.map")) {
            excludedDtsCount += 1;
          }
          continue;
        }
        cpSync(sourcePath, targetPath, { preserveTimestamps: true });
        copiedCount += 1;
      }
    }
  }

  walk(sourceDir, targetDir);
  return { copiedCount, excludedCount, excludedDtsCount };
}

function detectPnpmVersion(repoRoot) {
  try {
    return runCommandChecked("pnpm", ["--version"], { cwd: repoRoot, capture: true });
  } catch {
    return "unknown";
  }
}

function supportsGnuTarSort() {
  const probe = spawnSync("tar", ["--version"], { encoding: "utf8" });
  return probe.status === 0 && /GNU tar/iu.test(probe.stdout);
}

function createTarGzArchive(stagingParent, archivePath) {
  const args = supportsGnuTarSort()
    ? ["--sort=name", "--owner=0", "--group=0", "--numeric-owner", "-czf", archivePath, "-C", stagingParent, "release"]
    : ["-czf", archivePath, "-C", stagingParent, "release"];
  runCommandChecked("tar", args, { cwd: stagingParent, capture: true });
}

function resolveGeneratedPrismaDir(apiDir) {
  const directCandidate = join(apiDir, "node_modules", ".prisma");
  if (existsSync(join(directCandidate, "client"))) {
    return directCandidate;
  }
  const apiPkgJson = join(apiDir, "package.json");
  if (existsSync(apiPkgJson)) {
    try {
      const req = createRequire(apiPkgJson);
      const clientPkgDir = dirname(req.resolve("@prisma/client/package.json"));
      const pnpmSibling = resolve(clientPkgDir, "..", "..", ".prisma");
      if (existsSync(join(pnpmSibling, "client"))) {
        return pnpmSibling;
      }
    } catch {
      // @prisma/client not installed yet (e.g., dry-run before pnpm install)
    }
  }
  return null;
}

export function inspectBuildArtifacts(repoRoot) {
  const sharedDistDir = join(repoRoot, "packages", "shared-domain", "dist");
  const apiDistDir = join(repoRoot, "services", "api", "dist");
  const webDistDir = join(repoRoot, "apps", "web-admin", "dist");
  const deployDir = join(repoRoot, "deploy");

  const sharedFiles = collectFilesRecursively(sharedDistDir);
  const apiAllFiles = collectFilesRecursively(apiDistDir);
  const apiKeptFiles = apiAllFiles.filter((file) => !shouldExcludeApiDistFile(file));
  const apiStrippedDts = apiAllFiles.filter(
    (file) => file.endsWith(".d.ts") || file.endsWith(".d.ts.map")
  );
  const webFiles = collectFilesRecursively(webDistDir);
  const deployFiles = collectFilesRecursively(deployDir);

  return {
    sharedDomain: {
      distPresent: existsSync(sharedDistDir),
      totalFiles: sharedFiles.length,
      keptFiles: sharedFiles.filter((file) => !shouldExcludeApiDistFile(file)).length
    },
    api: {
      distPresent: existsSync(apiDistDir),
      entryPresent: existsSync(join(apiDistDir, "main.js")),
      totalFiles: apiAllFiles.length,
      keptFiles: apiKeptFiles.length,
      strippedDtsCount: apiStrippedDts.length,
      assetsPresent: existsSync(join(repoRoot, "services", "api", "assets")),
      prismaClientPresent: resolveGeneratedPrismaDir(join(repoRoot, "services", "api")) !== null
    },
    webAdmin: {
      distPresent: existsSync(webDistDir),
      indexHtmlPresent: existsSync(join(webDistDir, "index.html")),
      totalFiles: webFiles.length,
      precompressedGzCount: webFiles.filter((file) => file.endsWith(".gz")).length,
      precompressedBrCount: webFiles.filter((file) => file.endsWith(".br")).length
    },
    deploy: {
      dirPresent: existsSync(deployDir),
      totalFiles: deployFiles.length
    }
  };
}

export function buildReleasePlan(options) {
  const repoRoot = options.repoRoot;
  const git = readGitMetadata(repoRoot);
  const migrations = countMigrations(repoRoot);
  const now = new Date();
  const releaseId = options.releaseId ?? `${formatReleaseTimestamp(now)}-${git.shortSha}`;
  const outDir = resolve(repoRoot, options.outDir ?? join("dist", "release-bundles"));
  const bundleFilename = `jiangkong-release-${releaseId}.tar.gz`;
  const bundlePath = join(outDir, bundleFilename);
  const artifacts = inspectBuildArtifacts(repoRoot);

  return {
    schemaVersion: 1,
    dryRun: options.dryRun,
    skipBuild: options.skipBuild,
    skipProdDeps: options.skipProdDeps,
    releaseId,
    builtAt: now.toISOString(),
    gitSha: git.gitSha,
    shortSha: git.shortSha,
    branch: git.branch,
    workingTreeClean: git.workingTreeClean,
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.versions.node,
    pnpmVersion: detectPnpmVersion(repoRoot),
    migrationCount: migrations.count,
    latestMigration: migrations.latestMigration,
    outDir,
    bundleFilename,
    bundlePath,
    checksumPath: `${bundlePath}.sha256`,
    manifestPath: join(outDir, `jiangkong-release-${releaseId}.manifest.json`),
    excludedApiDistPatterns: ["*.d.ts", "*.d.ts.map", "*.d.cts", "*.d.mts", "*.tsbuildinfo"],
    plannedComponents: [
      "packages/shared-domain/dist (runtime JS without .d.ts)",
      "services/api/dist (runtime JS without .d.ts / .tsbuildinfo)",
      "services/api/prisma (schema.prisma, migrations/, runtime grant SQL)",
      "services/api/scripts (operational maintenance scripts)",
      "services/api/assets (fonts and document assets)",
      options.skipProdDeps
        ? "services/api/node_modules (skipped via --skip-prod-deps)"
        : "services/api/node_modules (pruned via pnpm --prod deploy + generated .prisma/client)",
      "apps/web-admin/dist (including .gz / .br precompressed assets)",
      "deploy/ (blue-green, nginx, systemd, postgresql, sysctl, logrotate)",
      "scripts/ops/ (runtime grant & private-libpq helper scripts)",
      "release-manifest.json + SHA256SUMS"
    ],
    artifacts
  };
}

function buildWorkspaceArtifacts(repoRoot) {
  runCommandChecked("pnpm", ["--filter", "@jiangkong/shared-domain", "build"], { cwd: repoRoot });
  runCommandChecked("pnpm", ["--filter", "@jiangkong/api", "exec", "prisma", "generate"], {
    cwd: repoRoot
  });
  runCommandChecked("pnpm", ["--filter", "@jiangkong/api", "build"], { cwd: repoRoot });
  runCommandChecked("pnpm", ["--filter", "@jiangkong/web-admin", "build"], { cwd: repoRoot });
}

function normalizeCopiedTreePermissions(rootDir) {
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    const fullPath = join(rootDir, entry.name);
    if (entry.isDirectory()) {
      chmodSync(fullPath, 0o755);
      normalizeCopiedTreePermissions(fullPath);
    } else if (entry.isFile()) {
      const currentMode = statSync(fullPath).mode;
      chmodSync(fullPath, (currentMode & 0o111) !== 0 ? 0o755 : 0o644);
    }
  }
}

export function stageBundledPrismaCli(repoRoot, targetNodeModules) {
  const apiPkgJson = join(repoRoot, "services", "api", "package.json");
  let prismaPkgJsonPath;
  try {
    const req = createRequire(apiPkgJson);
    prismaPkgJsonPath = req.resolve("prisma/package.json");
  } catch (error) {
    throw new Error(`未找到 prisma CLI 包，无法打包离线迁移入口: ${error.message}`);
  }

  const prismaSourceDir = dirname(prismaPkgJsonPath);
  const prismaPkg = JSON.parse(readFileSync(prismaPkgJsonPath, "utf8"));
  const expectedEnginesVersion = prismaPkg.dependencies?.["@prisma/engines"] ?? prismaPkg.version;

  const targetEnginesLink = join(targetNodeModules, "@prisma", "engines");
  if (!existsSync(targetEnginesLink)) {
    const pnpmStoreDir = join(targetNodeModules, ".pnpm");
    if (!existsSync(pnpmStoreDir)) {
      throw new Error("裁剪后的生产依赖缺少 .pnpm 目录，无法定位 @prisma/engines");
    }
    const pnpmEntries = readdirSync(pnpmStoreDir).sort(asciiCompare);
    const exactPrefix = `@prisma+engines@${expectedEnginesVersion}`;
    const enginesEntry =
      pnpmEntries.find(
        (entry) =>
          (entry === exactPrefix || entry.startsWith(`${exactPrefix}_`)) &&
          existsSync(join(pnpmStoreDir, entry, "node_modules", "@prisma", "engines", "package.json"))
      ) ??
      pnpmEntries.find(
        (entry) =>
          entry.startsWith("@prisma+engines@") &&
          existsSync(join(pnpmStoreDir, entry, "node_modules", "@prisma", "engines", "package.json"))
      );
    if (!enginesEntry) {
      throw new Error("裁剪后的生产依赖缺少 @prisma/engines，无法启用离线 prisma CLI");
    }
    mkdirSync(join(targetNodeModules, "@prisma"), { recursive: true });
    symlinkSync(
      `../.pnpm/${enginesEntry}/node_modules/@prisma/engines`,
      targetEnginesLink
    );
  }

  const releasePrismaDir = join(targetNodeModules, "prisma");
  rmSync(releasePrismaDir, { recursive: true, force: true });
  copyFilteredTree(
    prismaSourceDir,
    releasePrismaDir,
    (relPath) => relPath === "node_modules" || relPath.startsWith("node_modules/")
  );
  normalizeCopiedTreePermissions(releasePrismaDir);
  const prismaCliEntry = join(releasePrismaDir, "build", "index.js");
  if (!existsSync(prismaCliEntry)) {
    throw new Error(`打包后的 prisma CLI 缺少入口文件: ${prismaCliEntry}`);
  }
  chmodSync(prismaCliEntry, 0o755);

  const binDir = join(targetNodeModules, ".bin");
  mkdirSync(binDir, { recursive: true });
  const prismaBinPath = join(binDir, "prisma");
  rmSync(prismaBinPath, { force: true });
  symlinkSync("../prisma/build/index.js", prismaBinPath);
}

function stagePrunedApiProductionDeps(repoRoot, releaseApiDir, releaseSharedDistDir) {
  const deployTmp = mkdtempSync(join(tmpdir(), "jiangkong-pnpm-deploy-"));
  try {
    runCommandChecked(
      "pnpm",
      ["--filter", "@jiangkong/api", "--prod", "deploy", deployTmp],
      { cwd: repoRoot, env: { ...process.env, CI: "true" } }
    );

    const deployedNodeModules = join(deployTmp, "node_modules");
    if (!existsSync(deployedNodeModules)) {
      throw new Error("pnpm --prod deploy 未生成 node_modules 目录");
    }

    const targetNodeModules = join(releaseApiDir, "node_modules");
    try {
      renameSync(deployedNodeModules, targetNodeModules);
    } catch (error) {
      if (error?.code !== "EXDEV") throw error;
      cpSync(deployedNodeModules, targetNodeModules, {
        recursive: true,
        dereference: false,
        verbatimSymlinks: true,
        preserveTimestamps: true
      });
    }

    // Ensure generated Prisma Client engine & bindings are present in pruned node_modules
    // (both at node_modules/.prisma and sibling to the resolved @prisma/client package inside .pnpm/)
    const generatedPrismaSource = resolveGeneratedPrismaDir(join(repoRoot, "services", "api"));
    if (!generatedPrismaSource) {
      throw new Error(
        "未找到已生成的 .prisma/client（请先执行 pnpm --filter @jiangkong/api exec prisma generate）"
      );
    }
    const rootPrismaTarget = join(targetNodeModules, ".prisma");
    rmSync(rootPrismaTarget, { recursive: true, force: true });
    cpSync(generatedPrismaSource, rootPrismaTarget, {
      recursive: true,
      preserveTimestamps: true
    });
    const deployedPrismaClient = join(targetNodeModules, "@prisma", "client");
    if (existsSync(deployedPrismaClient)) {
      const realClientDir = realpathSync(deployedPrismaClient);
      const siblingPrismaDir = resolve(realClientDir, "..", "..", ".prisma");
      if (siblingPrismaDir !== rootPrismaTarget) {
        rmSync(siblingPrismaDir, { recursive: true, force: true });
        cpSync(generatedPrismaSource, siblingPrismaDir, {
          recursive: true,
          preserveTimestamps: true
        });
      }
    }

    // Ensure @jiangkong/shared-domain inside api/node_modules has clean built dist without .d.ts
    const sharedPkgTarget = join(targetNodeModules, "@jiangkong", "shared-domain");
    if (existsSync(sharedPkgTarget)) {
      const targetStat = lstatSync(sharedPkgTarget);
      if (targetStat.isSymbolicLink()) {
        rmSync(sharedPkgTarget, { force: true });
      }
      mkdirSync(sharedPkgTarget, { recursive: true });
      cpSync(
        join(repoRoot, "packages", "shared-domain", "package.json"),
        join(sharedPkgTarget, "package.json"),
        { preserveTimestamps: true }
      );
      rmSync(join(sharedPkgTarget, "dist"), { recursive: true, force: true });
      cpSync(releaseSharedDistDir, join(sharedPkgTarget, "dist"), {
        recursive: true,
        preserveTimestamps: true
      });
    }

    // Bundle self-contained prisma CLI (with @prisma/engines already in prod deps) for offline migrate deploy
    stageBundledPrismaCli(repoRoot, targetNodeModules);
  } finally {
    rmSync(deployTmp, { recursive: true, force: true });
  }
}

async function generateSha256Sums(releaseRoot) {
  const files = collectFilesRecursively(releaseRoot).filter((relPath) => relPath !== "SHA256SUMS");
  const lines = [];
  for (const relPath of files) {
    const digest = await sha256File(join(releaseRoot, relPath));
    lines.push(`${digest}  ./${relPath}`);
  }
  const content = `${lines.join("\n")}\n`;
  writeFileSync(join(releaseRoot, "SHA256SUMS"), content, "utf8");
  return files.length;
}

export async function packageReleaseBundle(options) {
  const repoRoot = options.repoRoot;
  const plan = buildReleasePlan(options);

  if (options.dryRun) {
    return plan;
  }

  if (!plan.workingTreeClean && !options.allowDirty) {
    throw new Error("工作树存在未提交改动；正式打包必须使用干净提交（测试时可显式传 --allow-dirty）");
  }

  if (!options.skipBuild) {
    buildWorkspaceArtifacts(repoRoot);
  }

  const sharedDistDir = join(repoRoot, "packages", "shared-domain", "dist");
  const apiDistDir = join(repoRoot, "services", "api", "dist");
  const webDistDir = join(repoRoot, "apps", "web-admin", "dist");

  if (!existsSync(join(sharedDistDir, "index.js"))) {
    throw new Error(`缺少 @jiangkong/shared-domain 构建产物: ${join(sharedDistDir, "index.js")}`);
  }
  if (!existsSync(join(apiDistDir, "main.js"))) {
    throw new Error(`缺少 @jiangkong/api 构建产物: ${join(apiDistDir, "main.js")}`);
  }
  if (!existsSync(join(webDistDir, "index.html"))) {
    throw new Error(`缺少 @jiangkong/web-admin 构建产物: ${join(webDistDir, "index.html")}`);
  }

  const stagingParent = mkdtempSync(join(tmpdir(), "jiangkong-release-bundle-"));
  const releaseRoot = join(stagingParent, "release");

  try {
    mkdirSync(releaseRoot, { recursive: true });

    // 1. @jiangkong/shared-domain
    const releaseSharedDir = join(releaseRoot, "packages", "shared-domain");
    mkdirSync(releaseSharedDir, { recursive: true });
    cpSync(
      join(repoRoot, "packages", "shared-domain", "package.json"),
      join(releaseSharedDir, "package.json"),
      { preserveTimestamps: true }
    );
    const sharedStats = copyFilteredTree(
      sharedDistDir,
      join(releaseSharedDir, "dist"),
      (relPath, isDir) => !isDir && shouldExcludeApiDistFile(relPath)
    );

    // 2. @jiangkong/api dist (stripped of .d.ts / .d.ts.map / .tsbuildinfo)
    const releaseApiDir = join(releaseRoot, "api");
    mkdirSync(releaseApiDir, { recursive: true });
    cpSync(
      join(repoRoot, "services", "api", "package.json"),
      join(releaseApiDir, "package.json"),
      { preserveTimestamps: true }
    );
    const apiDistStats = copyFilteredTree(
      apiDistDir,
      join(releaseApiDir, "dist"),
      (relPath, isDir) => !isDir && shouldExcludeApiDistFile(relPath)
    );

    // 3. @jiangkong/api prisma (schema + migrations + runtime grant SQL)
    const releasePrismaDir = join(releaseApiDir, "prisma");
    mkdirSync(releasePrismaDir, { recursive: true });
    cpSync(
      join(repoRoot, "services", "api", "prisma", "schema.prisma"),
      join(releasePrismaDir, "schema.prisma"),
      { preserveTimestamps: true }
    );
    cpSync(
      join(repoRoot, "services", "api", "prisma", "migrations"),
      join(releasePrismaDir, "migrations"),
      { recursive: true, preserveTimestamps: true }
    );
    for (const sqlFile of RUNTIME_GRANT_SQL_FILES) {
      const sourceSql = join(repoRoot, "services", "api", "prisma", sqlFile);
      if (existsSync(sourceSql)) {
        cpSync(sourceSql, join(releasePrismaDir, sqlFile), { preserveTimestamps: true });
      }
    }
    for (const cjsFile of RUNTIME_PRISMA_CJS_FILES) {
      const sourceCjs = join(repoRoot, "services", "api", "prisma", cjsFile);
      if (existsSync(sourceCjs)) {
        cpSync(sourceCjs, join(releasePrismaDir, cjsFile), { preserveTimestamps: true });
      }
    }
    // Fail closed if any compiled JS in release/api/dist requires a prisma/*.cjs file not bundled
    const prismaRequireRegex = /["']\.\.\/\.\.\/prisma\/([A-Za-z0-9._-]+\.cjs)["']/gu;
    const missingPrismaRuntimeFiles = new Set();
    for (const relDistFile of collectFilesRecursively(join(releaseApiDir, "dist"))) {
      if (!relDistFile.endsWith(".js") && !relDistFile.endsWith(".cjs")) continue;
      const content = readFileSync(join(releaseApiDir, "dist", relDistFile), "utf8");
      for (const match of content.matchAll(prismaRequireRegex)) {
        const requiredCjs = match[1];
        if (!existsSync(join(releasePrismaDir, requiredCjs))) {
          missingPrismaRuntimeFiles.add(requiredCjs);
        }
      }
    }
    if (missingPrismaRuntimeFiles.size > 0) {
      throw new Error(
        `发布包缺少运行时依赖的 prisma/*.cjs 文件: ${[...missingPrismaRuntimeFiles].sort(asciiCompare).join(", ")}`
      );
    }

    // 4. @jiangkong/api operational scripts & assets
    const apiScriptsSource = join(repoRoot, "services", "api", "scripts");
    if (existsSync(apiScriptsSource)) {
      copyFilteredTree(
        apiScriptsSource,
        join(releaseApiDir, "scripts"),
        (relPath) => shouldExcludeApiScriptFile(relPath)
      );
    }
    const apiAssetsSource = join(repoRoot, "services", "api", "assets");
    if (existsSync(apiAssetsSource)) {
      cpSync(apiAssetsSource, join(releaseApiDir, "assets"), {
        recursive: true,
        preserveTimestamps: true
      });
    }

    // 5. Pruned production dependencies for API
    if (!options.skipProdDeps) {
      stagePrunedApiProductionDeps(repoRoot, releaseApiDir, join(releaseSharedDir, "dist"));
    }

    // 6. @jiangkong/web-admin dist (including .gz and .br precompressed assets)
    const releaseWebDistDir = join(releaseRoot, "web-admin", "dist");
    const webStats = copyFilteredTree(webDistDir, releaseWebDistDir, null);
    const webPackedFiles = collectFilesRecursively(releaseWebDistDir);

    // 7. deploy/ IaC & scripts
    const deploySource = join(repoRoot, "deploy");
    const releaseDeployDir = join(releaseRoot, "deploy");
    if (existsSync(deploySource)) {
      cpSync(deploySource, releaseDeployDir, { recursive: true, preserveTimestamps: true });
      for (const relFile of collectFilesRecursively(releaseDeployDir)) {
        if (relFile.endsWith(".sh")) {
          chmodSync(join(releaseDeployDir, relFile), 0o755);
        }
      }
    }

    // 8. Essential scripts/ops/ helpers for post-migration runtime-role grants
    const releaseOpsDir = join(releaseRoot, "scripts", "ops");
    mkdirSync(releaseOpsDir, { recursive: true });
    for (const helper of OPS_HELPER_FILES) {
      const sourceHelper = join(repoRoot, "scripts", "ops", helper);
      if (existsSync(sourceHelper)) {
        const targetHelper = join(releaseOpsDir, helper);
        cpSync(sourceHelper, targetHelper, { preserveTimestamps: true });
        if (helper.endsWith(".sh")) {
          chmodSync(targetHelper, 0o755);
        }
      }
    }

    // 9. release-manifest.json
    const migrations = countMigrations(repoRoot);
    const manifest = {
      schemaVersion: 1,
      releaseId: plan.releaseId,
      gitSha: plan.gitSha,
      shortSha: plan.shortSha,
      branch: plan.branch,
      workingTreeClean: plan.workingTreeClean,
      platform: plan.platform,
      arch: plan.arch,
      builtAt: plan.builtAt,
      nodeVersion: plan.nodeVersion,
      pnpmVersion: plan.pnpmVersion,
      migrationCount: migrations.count,
      latestMigration: migrations.latestMigration,
      sharedDomain: {
        distFiles: sharedStats.copiedCount,
        strippedTypeFiles: sharedStats.excludedCount
      },
      api: {
        distFiles: apiDistStats.copiedCount,
        strippedDtsCount: apiDistStats.excludedDtsCount,
        strippedTotalCount: apiDistStats.excludedCount,
        hasAssets: existsSync(join(releaseApiDir, "assets")),
        prodDepsPruned: !options.skipProdDeps,
        hasPrismaClient: existsSync(join(releaseApiDir, "node_modules", ".prisma", "client")),
        hasPrismaCli: existsSync(join(releaseApiDir, "node_modules", ".bin", "prisma"))
      },
      webAdmin: {
        distFiles: webStats.copiedCount,
        precompressedGzCount: webPackedFiles.filter((file) => file.endsWith(".gz")).length,
        precompressedBrCount: webPackedFiles.filter((file) => file.endsWith(".br")).length
      },
      deployFiles: collectFilesRecursively(releaseDeployDir)
    };
    writeFileSync(
      join(releaseRoot, "release-manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      "utf8"
    );

    // 10. SHA256SUMS inside release/
    const checksummedFiles = await generateSha256Sums(releaseRoot);

    // 11. Create reproducible tarball + sidecar .sha256 + .manifest.json
    mkdirSync(plan.outDir, { recursive: true });
    createTarGzArchive(stagingParent, plan.bundlePath);

    const bundleSizeBytes = statSync(plan.bundlePath).size;
    const bundleSha256 = await sha256File(plan.bundlePath);
    writeFileSync(plan.checksumPath, `${bundleSha256}  ${plan.bundleFilename}\n`, "utf8");

    const finalManifest = {
      ...manifest,
      bundle: {
        filename: plan.bundleFilename,
        sizeBytes: bundleSizeBytes,
        sha256: bundleSha256,
        checksummedFiles
      }
    };
    writeFileSync(plan.manifestPath, `${JSON.stringify(finalManifest, null, 2)}\n`, "utf8");

    return {
      ...plan,
      bundleSizeBytes,
      bundleSha256,
      checksummedFiles,
      manifest: finalManifest
    };
  } finally {
    rmSync(stagingParent, { recursive: true, force: true });
  }
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`参数错误: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
    return;
  }

  if (options.help) {
    process.stdout.write(HELP_TEXT);
    return;
  }

  try {
    const result = await packageReleaseBundle(options);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`发布包构建失败: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
