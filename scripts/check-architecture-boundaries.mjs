#!/usr/bin/env node
/**
 * 架构与模块依赖边界静态门禁（AST 级只读检查 + 存量只减不增棘轮）。
 *
 * 用法：
 *   node scripts/check-architecture-boundaries.mjs                  # 检查当前仓库（新增违规立即失败）
 *   node scripts/check-architecture-boundaries.mjs --strict-baseline # 同时要求基线无过时条目
 *   node scripts/check-architecture-boundaries.mjs --update-baseline # 按当前仓库收紧/刷新基线文件
 *   node scripts/check-architecture-boundaries.mjs --json            # 输出 JSON 结构化报告
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_ROOT = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
const DEFAULT_BASELINE_REL = "scripts/architecture-boundaries-baseline.json";

const require = createRequire(import.meta.url);
function loadTypeScript(repoRoot) {
  const candidates = [
    path.join(repoRoot, "services/api/node_modules/typescript"),
    path.join(repoRoot, "apps/web-admin/node_modules/typescript"),
    path.join(repoRoot, "packages/shared-domain/node_modules/typescript"),
    path.join(DEFAULT_ROOT, "services/api/node_modules/typescript"),
    "typescript"
  ];
  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch {
      // try next
    }
  }
  throw new Error("无法加载 typescript 编译器用于 AST 边界扫描");
}

const SKIP_DIRS = new Set(["node_modules", "dist", ".git", "migrations", "coverage"]);

/** 业务基础设施特例：探活接口允许直连 PrismaService 检查数据库连通性。 */
const ALLOWED_PRISMA_CONTROLLERS = new Set(["services/api/src/health.controller.ts"]);

/** 前端鉴权底座特例：Token 刷新流程本身处于 apiFetch 之下，允许内部调用 fetch。 */
const ALLOWED_WEB_DIRECT_FETCH_FILES = new Set(["apps/web-admin/src/auth/auth.store.ts"]);

/** 公共领域包禁止依赖的运行时/框架模块前缀。 */
const FORBIDDEN_SHARED_DOMAIN_SPECIFIERS = [
  /^node:/u,
  /^@nestjs\//u,
  /^@prisma\//u,
  /^vue$/u,
  /^vue-router$/u,
  /^pinia$/u,
  /^tdesign-vue-next$/u
];

function toPosix(filePath) {
  return filePath.split(path.sep).join("/");
}

function walkSourceFiles(dir) {
  const files = [];
  if (!fs.existsSync(dir)) return files;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkSourceFiles(fullPath));
    } else if (/\.(ts|tsx|vue)$/u.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

export function isNonProductionFile(relativePosixPath) {
  const base = path.posix.basename(relativePosixPath);
  return (
    /\.(spec|test|e2e-spec|e2e)\.(ts|tsx|js|mjs|cjs)$/u.test(base) ||
    /\.(test-support|fixture)\.(ts|tsx|js|mjs|cjs)$/u.test(base) ||
    relativePosixPath.includes("/testing/") ||
    relativePosixPath.includes("/__tests__/") ||
    relativePosixPath.includes("/e2e/") ||
    base.endsWith(".d.ts")
  );
}

function extractVueScripts(source) {
  const blocks = [];
  const regex = /<script\b[^>]*>([\s\S]*?)<\/script>/giu;
  let match;
  while ((match = regex.exec(source)) !== null) {
    blocks.push(match[1]);
  }
  return blocks.join("\n;\n");
}

function resolveRelativeImport(fromFile, spec, knownFilesSet) {
  if (!spec.startsWith(".")) return null;
  const dir = path.dirname(fromFile);
  const resolved = path.resolve(dir, spec);
  const stripped = resolved.replace(/\.(js|mjs|cjs)$/u, "");
  const candidates = [
    resolved,
    `${resolved}.ts`,
    `${resolved}.tsx`,
    `${resolved}.vue`,
    path.join(resolved, "index.ts"),
    path.join(resolved, "index.tsx"),
    `${stripped}.ts`,
    `${stripped}.tsx`,
    `${stripped}.vue`,
    path.join(stripped, "index.ts")
  ];
  for (const candidate of candidates) {
    if (knownFilesSet.has(candidate)) return candidate;
  }
  return null;
}

function getApiDomain(repoRoot, filePath) {
  const rel = toPosix(path.relative(path.join(repoRoot, "services/api/src"), filePath));
  const parts = rel.split("/");
  return parts.length > 1 ? parts[0] : "__root__";
}

function getWebLayer(repoRoot, filePath) {
  const rel = toPosix(path.relative(path.join(repoRoot, "apps/web-admin/src"), filePath));
  const parts = rel.split("/");
  if (parts[0] === "pages") {
    return { layer: "pages", domain: parts.length >= 3 ? parts[1] : "__pages_root__" };
  }
  return { layer: parts[0], domain: null };
}

function isTypeOnlyImportDeclaration(ts, node) {
  if (node.importClause?.isTypeOnly) return true;
  const nb = node.importClause?.namedBindings;
  if (nb && ts.isNamedImports(nb) && nb.elements.length > 0 && !node.importClause?.name) {
    return nb.elements.every((el) => el.isTypeOnly);
  }
  return false;
}

function findStronglyConnectedCycles(adjacencyMap) {
  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const cycles = [];

  function strongConnect(node) {
    indices.set(node, index);
    lowlink.set(node, index);
    index += 1;
    stack.push(node);
    onStack.add(node);

    for (const next of adjacencyMap.get(node) ?? []) {
      if (!indices.has(next)) {
        strongConnect(next);
        lowlink.set(node, Math.min(lowlink.get(node), lowlink.get(next)));
      } else if (onStack.has(next)) {
        lowlink.set(node, Math.min(lowlink.get(node), indices.get(next)));
      }
    }

    if (lowlink.get(node) === indices.get(node)) {
      const component = [];
      let member;
      do {
        member = stack.pop();
        onStack.delete(member);
        component.push(member);
      } while (member !== node);
      if (component.length > 1) {
        cycles.push(component.sort());
      } else if (component.length === 1 && adjacencyMap.get(component[0])?.has(component[0])) {
        cycles.push(component);
      }
    }
  }

  for (const node of [...adjacencyMap.keys()].sort()) {
    if (!indices.has(node)) strongConnect(node);
  }
  return cycles.sort((a, b) => a[0].localeCompare(b[0]));
}

const DISALLOWED_DTO_UTILITY_TYPES = new Set([
  "Record",
  "Omit",
  "Pick",
  "Partial",
  "Required",
  "Readonly",
  "Parameters",
  "ConstructorParameters",
  "ReturnType",
  "InstanceType",
  "ThisParameterType",
  "OmitThisParameter",
  "Exclude",
  "Extract",
  "NonNullable",
  "Awaited",
  "Object",
  "Array",
  "ReadonlyArray",
  "Map",
  "Set"
]);

function getEntityNameRoot(ts, entityName) {
  let current = entityName;
  while (ts.isQualifiedName(current)) {
    current = current.left;
  }
  return current;
}

function getDecoratorName(ts, decorator) {
  const expr = decorator.expression;
  if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression)) {
    return { name: expr.expression.text, args: expr.arguments };
  }
  if (ts.isIdentifier(expr)) {
    return { name: expr.text, args: [] };
  }
  return null;
}

function isTypeOnlyImportedSymbol(ts, checker, typeName) {
  const rootId = getEntityNameRoot(ts, typeName);
  const candidates = [checker.getSymbolAtLocation(rootId), checker.getSymbolAtLocation(typeName)].filter(Boolean);
  for (const sym of candidates) {
    for (const decl of sym.declarations ?? []) {
      if (ts.isImportSpecifier(decl)) {
        if (decl.isTypeOnly) return true;
        const clause = decl.parent?.parent;
        if (clause && ts.isImportClause(clause) && clause.isTypeOnly) return true;
      } else if (ts.isImportClause(decl) && decl.isTypeOnly) {
        return true;
      } else if (ts.isNamespaceImport(decl)) {
        const clause = decl.parent;
        if (clause && ts.isImportClause(clause) && clause.isTypeOnly) return true;
      } else if (ts.isExportSpecifier(decl)) {
        if (decl.isTypeOnly) return true;
        const expDecl = decl.parent?.parent;
        if (expDecl && ts.isExportDeclaration(expDecl) && expDecl.isTypeOnly) return true;
      }
    }
  }
  return false;
}

function isAllowedComputedSymbolProperty(ts, nameNode) {
  if (!ts.isComputedPropertyName(nameNode)) return false;
  const expr = nameNode.expression;
  return !(ts.isStringLiteralLike(expr) || ts.isNumericLiteral(expr));
}

function findUndecoratedDtoProperties(ts, checker, repoRoot, classDecl) {
  const issues = [];
  const seenDecls = new Set();

  const inspectDecl = (decl, ownerName) => {
    if (seenDecls.has(decl)) return;
    seenDecls.add(decl);

    if (ts.isPropertyDeclaration(decl)) {
      const isStatic = decl.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword);
      if (isStatic || isAllowedComputedSymbolProperty(ts, decl.name)) return;
      const decorators = ts.canHaveDecorators(decl) ? ts.getDecorators(decl) : undefined;
      if (!decorators || decorators.length === 0) {
        const sf = decl.getSourceFile();
        const line = sf.getLineAndCharacterOfPosition(decl.getStart(sf)).line + 1;
        const rel = toPosix(path.relative(repoRoot, sf.fileName));
        issues.push(`${ownerName}.${decl.name.getText(sf)} 缺少校验装饰器 (${rel}:${line})`);
      }
      return;
    }

    if (ts.isParameter(decl) && decl.parent && ts.isParameterPropertyDeclaration(decl, decl.parent)) {
      const decorators = ts.canHaveDecorators(decl) ? ts.getDecorators(decl) : undefined;
      if (!decorators || decorators.length === 0) {
        const sf = decl.getSourceFile();
        const line = sf.getLineAndCharacterOfPosition(decl.getStart(sf)).line + 1;
        const rel = toPosix(path.relative(repoRoot, sf.fileName));
        issues.push(`${ownerName}.${decl.name.getText(sf)} 构造函数属性参数缺少校验装饰器 (${rel}:${line})`);
      }
    }
  };

  const classType = checker.getTypeAtLocation(classDecl);
  const rootClassName = classDecl.name?.text ?? "AnonymousDto";
  for (const prop of classType.getProperties()) {
    for (const decl of prop.declarations ?? []) {
      const declClass = decl.parent && ts.isClassDeclaration(decl.parent) ? decl.parent : null;
      if (!declClass) continue;
      inspectDecl(decl, declClass.name?.text ?? rootClassName);
    }
  }
  for (const member of classDecl.members) {
    inspectDecl(member, rootClassName);
  }
  return issues;
}

function findEnclosingMethodName(ts, paramNode) {
  let current = paramNode.parent;
  while (current) {
    if (ts.isMethodDeclaration(current) && current.name) {
      return current.name.getText(current.getSourceFile());
    }
    current = current.parent;
  }
  return null;
}

function collectControllerUnsafeInputs(ts, repoRoot, prodFiles) {
  const controllerFiles = prodFiles.filter(
    (f) => f.pkg === "api" && f.relPath.endsWith(".controller.ts")
  );
  if (controllerFiles.length === 0) return [];

  const apiTsConfigPath = path.join(repoRoot, "services/api/tsconfig.json");
  let program;
  if (fs.existsSync(apiTsConfigPath)) {
    const configFile = ts.readConfigFile(apiTsConfigPath, ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(
      configFile.config,
      ts.sys,
      path.dirname(apiTsConfigPath)
    );
    const rootNames = [...new Set([...parsed.fileNames, ...controllerFiles.map((f) => f.fullPath)])];
    program = ts.createProgram(rootNames, parsed.options);
  } else {
    const apiFiles = prodFiles.filter((f) => f.pkg === "api").map((f) => f.fullPath);
    program = ts.createProgram(apiFiles, {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      moduleResolution: ts.ModuleResolutionKind.NodeJs,
      experimentalDecorators: true,
      emitDecoratorMetadata: true,
      strict: true,
      noLib: true,
      skipLibCheck: true
    });
  }

  const checker = program.getTypeChecker();
  const violations = [];

  for (const ctrl of controllerFiles) {
    const sf = program.getSourceFile(ctrl.fullPath);
    if (!sf) continue;

    const visit = (node) => {
      if (ts.isParameter(node)) {
        const decorators = ts.canHaveDecorators(node) ? ts.getDecorators(node) : undefined;
        let targetsInput = false;
        let matchedLabel = "";
        for (const dec of decorators ?? []) {
          const info = getDecoratorName(ts, dec);
          if (!info) continue;
          if (info.name === "Body") {
            targetsInput = true;
            matchedLabel = "@Body";
            break;
          }
          if (info.name === "Query") {
            const firstArg = info.args[0];
            if (!firstArg || !ts.isStringLiteralLike(firstArg)) {
              targetsInput = true;
              matchedLabel = "@Query()";
              break;
            }
          }
        }

        if (targetsInput) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          const paramName = node.name.getText(sf);
          const methodName = findEnclosingMethodName(ts, node);
          const prefix = methodName
            ? `${ctrl.relPath}:${line} ${methodName} ${matchedLabel} (${paramName})`
            : `${ctrl.relPath}:${line} ${matchedLabel} (${paramName})`;
          const typeNode = node.type;

          if (!typeNode) {
            violations.push(`${prefix}: 缺少 TypeScript DTO 类型注解`);
          } else if (!ts.isTypeReferenceNode(typeNode)) {
            violations.push(`${prefix}: 禁止使用非命名类引用类型 (${typeNode.getText(sf)})`);
          } else {
            const typeText = typeNode.getText(sf);
            const rawName = ts.isIdentifier(typeNode.typeName)
              ? typeNode.typeName.text
              : typeNode.typeName.right.text;
            if (
              DISALLOWED_DTO_UTILITY_TYPES.has(rawName) ||
              (typeNode.typeArguments && typeNode.typeArguments.length > 0)
            ) {
              violations.push(`${prefix}: 禁止使用工具类型或泛型包装 (${typeText})`);
            } else if (isTypeOnlyImportedSymbol(ts, checker, typeNode.typeName)) {
              violations.push(`${prefix}: 禁止使用 type-only 导入 (${typeText})`);
            } else {
              const sym = checker.getSymbolAtLocation(typeNode.typeName);
              const resolved = sym && (sym.flags & ts.SymbolFlags.Alias)
                ? checker.getAliasedSymbol(sym)
                : sym;
              const decls = resolved?.declarations ?? [];
              const classDecl = decls.find((d) => ts.isClassDeclaration(d));
              if (!classDecl) {
                violations.push(
                  `${prefix}: DTO 目标必须解析为运行时 class，禁止 interface / type 别名或未解析类型 (${typeText})`
                );
              } else {
                const propIssues = findUndecoratedDtoProperties(ts, checker, repoRoot, classDecl);
                for (const issue of propIssues) {
                  violations.push(`${prefix}: ${issue}`);
                }
              }
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };

    visit(sf);
  }

  return violations.sort();
}

const CONTROLLER_HTTP_METHOD_DECORATORS = new Set([
  "Get",
  "Post",
  "Put",
  "Patch",
  "Delete",
  "Options",
  "Head",
  "All"
]);

const CONTROLLER_AUTH_DECORATORS = new Set([
  "Public",
  "RequireGlobalPositions",
  "RequireScopedPositions",
  "RequireProjectRole",
  "ServiceScopedAuth"
]);

const BANNED_LEGACY_POSITION_IDENTIFIERS = new Set([
  "RequirePositions",
  "UseAnyProjectPositionScope",
  "ANY_PROJECT_POSITION_SCOPE_KEY"
]);

function collectControllerAuthBoundaries(ts, repoRoot, prodFiles) {
  const missingAuthViolations = [];
  const legacyPositionViolations = [];
  const apiFiles = prodFiles.filter((f) => f.pkg === "api" && !f.fullPath.endsWith(".d.ts"));

  for (const file of apiFiles) {
    const raw = fs.readFileSync(file.fullPath, "utf8");
    const sf = ts.createSourceFile(file.fullPath, raw, ts.ScriptTarget.Latest, true);
    const isControllerFile = file.relPath.endsWith(".controller.ts");

    const checkLegacyNode = (node) => {
      if (ts.isIdentifier(node) && BANNED_LEGACY_POSITION_IDENTIFIERS.has(node.text)) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        legacyPositionViolations.push(`${file.relPath}:${line} 禁止残留或使用旧权限符号 ${node.text}`);
      } else if (
        isControllerFile &&
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "SetMetadata" &&
        node.arguments.length > 0
      ) {
        const firstArg = node.arguments[0];
        const rawKey = ts.isStringLiteralLike(firstArg)
          ? firstArg.text
          : ts.isIdentifier(firstArg)
            ? firstArg.text
            : null;
        if (
          rawKey &&
          new Set([
            "requiredPositions",
            "REQUIRED_POSITIONS_KEY",
            "anyProjectPositionScope",
            "ANY_PROJECT_POSITION_SCOPE_KEY",
            "requiredPositionScope",
            "POSITION_SCOPE_KEY",
            "serviceScopedAuth",
            "SERVICE_SCOPED_AUTH_KEY"
          ]).has(rawKey)
        ) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          legacyPositionViolations.push(
            `${file.relPath}:${line} 控制器禁止直接使用 SetMetadata(${rawKey}) 绕过标准权限装饰器`
          );
        }
      }
      ts.forEachChild(node, checkLegacyNode);
    };
    checkLegacyNode(sf);

    if (!isControllerFile) continue;

    const visitClass = (node) => {
      if (ts.isClassDeclaration(node)) {
        const className = node.name?.text ?? "AnonymousController";
        const classDecorators = (ts.canHaveDecorators(node) ? ts.getDecorators(node) : undefined) ?? [];
        const classAuths = new Set();
        let hasControllerDecorator = false;
        for (const dec of classDecorators) {
          const info = getDecoratorName(ts, dec);
          if (!info) continue;
          if (info.name === "Controller") hasControllerDecorator = true;
          if (CONTROLLER_AUTH_DECORATORS.has(info.name)) classAuths.add(info.name);
        }

        const classLine = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        if (classAuths.has("RequireGlobalPositions") && classAuths.has("RequireScopedPositions")) {
          missingAuthViolations.push(
            `${className} 不可同时声明 @RequireGlobalPositions 与 @RequireScopedPositions (${file.relPath}:${classLine})`
          );
        }
        if (classAuths.has("RequireGlobalPositions") && classAuths.has("ServiceScopedAuth")) {
          missingAuthViolations.push(
            `${className} 不可将 @RequireGlobalPositions 与 @ServiceScopedAuth 混用 (${file.relPath}:${classLine})`
          );
        }
        if (classAuths.has("Public") && classAuths.size > 1) {
          missingAuthViolations.push(
            `${className} 不可将 @Public 与其他权限装饰器混用 (${file.relPath}:${classLine})`
          );
        }

        for (const member of node.members) {
          if (!ts.isMethodDeclaration(member)) continue;
          const decorators = (ts.canHaveDecorators(member) ? ts.getDecorators(member) : undefined) ?? [];
          let httpMethodName = null;
          const methodAuths = new Set();
          for (const dec of decorators) {
            const info = getDecoratorName(ts, dec);
            if (!info) continue;
            if (CONTROLLER_HTTP_METHOD_DECORATORS.has(info.name)) {
              httpMethodName = info.name;
            }
            if (CONTROLLER_AUTH_DECORATORS.has(info.name)) {
              methodAuths.add(info.name);
            }
          }
          if (!httpMethodName) continue;

          const methodName = member.name ? member.name.getText(sf) : "anonymousHandler";
          const line = sf.getLineAndCharacterOfPosition(member.getStart(sf)).line + 1;
          if (!hasControllerDecorator) {
            missingAuthViolations.push(
              `${className}.${methodName} 使用了 @${httpMethodName} 但类缺少 @Controller 装饰器 (${file.relPath}:${line})`
            );
            continue;
          }
          if (methodAuths.has("RequireGlobalPositions") && methodAuths.has("RequireScopedPositions")) {
            missingAuthViolations.push(
              `${className}.${methodName} 不可同时声明 @RequireGlobalPositions 与 @RequireScopedPositions (${file.relPath}:${line})`
            );
          }
          if (methodAuths.has("RequireGlobalPositions") && methodAuths.has("ServiceScopedAuth")) {
            missingAuthViolations.push(
              `${className}.${methodName} 不可将 @RequireGlobalPositions 与 @ServiceScopedAuth 混用 (${file.relPath}:${line})`
            );
          }
          if (methodAuths.has("Public") && (methodAuths.size > 1 || classAuths.size > 0)) {
            missingAuthViolations.push(
              `${className}.${methodName} 不可将 @Public 与其他权限装饰器混用 (${file.relPath}:${line})`
            );
          }
          if (classAuths.size === 0 && methodAuths.size === 0) {
            missingAuthViolations.push(
              `${className}.${methodName} (@${httpMethodName}) 缺少显式权限声明 (${file.relPath}:${line})`
            );
          }
        }
      }
      ts.forEachChild(node, visitClass);
    };
    visitClass(sf);
  }

  return {
    missingAuthViolations: [...new Set(missingAuthViolations)].sort(),
    legacyPositionViolations: [...new Set(legacyPositionViolations)].sort()
  };
}

/**
 * 扫描指定仓库目录，返回全部硬红线命中项与棘轮项当前观测值。
 */
export function scanArchitectureBoundaries(repoRoot = DEFAULT_ROOT) {
  const ts = loadTypeScript(repoRoot);
  const packages = [
    { name: "shared-domain", dir: path.join(repoRoot, "packages/shared-domain/src") },
    { name: "api", dir: path.join(repoRoot, "services/api/src") },
    { name: "web-admin", dir: path.join(repoRoot, "apps/web-admin/src") }
  ];

  const prodFiles = [];
  for (const pkg of packages) {
    for (const fullPath of walkSourceFiles(pkg.dir)) {
      const relPath = toPosix(path.relative(repoRoot, fullPath));
      if (!isNonProductionFile(relPath)) {
        prodFiles.push({ pkg: pkg.name, fullPath, relPath });
      }
    }
  }
  prodFiles.sort((a, b) => a.relPath.localeCompare(b.relPath));

  const knownFilesSet = new Set(prodFiles.map((f) => f.fullPath));

  const hardViolations = {
    crossPackageBypass: [],
    sharedDomainPurity: [],
    sharedDomainCycles: [],
    webDirectFetch: [],
    webApiOrStoreUiImport: [],
    asAnyUsage: [],
    tsIgnoreUsage: [],
    apiControllerUnsafeInput: [],
    apiControllerMissingAuth: [],
    apiLegacyPositionDecoratorUsage: []
  };

  const ratcheted = {
    webLowerLayerUpwardImports: new Set(),
    webCrossPageDomainImports: new Set(),
    apiControllersUsingPrismaDirectly: new Set(),
    apiCrossModuleControllerImports: new Set(),
    apiForwardRefFiles: new Set(),
    apiRuntimeCycles: [],
    webRuntimeCycles: []
  };

  const apiRuntimeAdj = new Map();
  const webRuntimeAdj = new Map();
  const sharedAllAdj = new Map();

  for (const item of prodFiles) {
    if (item.pkg === "api") apiRuntimeAdj.set(item.relPath, new Set());
    else if (item.pkg === "web-admin") webRuntimeAdj.set(item.relPath, new Set());
    else sharedAllAdj.set(item.relPath, new Set());
  }

  for (const item of prodFiles) {
    const raw = fs.readFileSync(item.fullPath, "utf8");
    const isVue = item.fullPath.endsWith(".vue");
    const code = isVue ? extractVueScripts(raw) : raw;
    const sf = ts.createSourceFile(
      isVue ? `${item.fullPath}.ts` : item.fullPath,
      code,
      ts.ScriptTarget.Latest,
      true,
      item.fullPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );

    const imports = [];
    let hasForwardRef = false;
    let hasDirectFetch = false;
    let asAnyCount = 0;

    function visit(node) {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        imports.push({
          spec: node.moduleSpecifier.text,
          isTypeOnly: isTypeOnlyImportDeclaration(ts, node)
        });
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        imports.push({
          spec: node.moduleSpecifier.text,
          isTypeOnly: Boolean(node.isTypeOnly)
        });
      } else if (ts.isCallExpression(node)) {
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length >= 1) {
          const arg = node.arguments[0];
          if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
            imports.push({ spec: arg.text, isTypeOnly: false });
          }
        }
        if (item.pkg === "api" && ts.isIdentifier(node.expression) && node.expression.text === "forwardRef") {
          hasForwardRef = true;
        }
        if (
          item.pkg === "web-admin" &&
          ((ts.isIdentifier(node.expression) && node.expression.text === "fetch") ||
            (ts.isPropertyAccessExpression(node.expression) &&
              ts.isIdentifier(node.expression.expression) &&
              (node.expression.expression.text === "window" || node.expression.expression.text === "globalThis") &&
              node.expression.name.text === "fetch"))
        ) {
          hasDirectFetch = true;
        }
      } else if (ts.isAsExpression(node) && node.type.kind === ts.SyntaxKind.AnyKeyword) {
        asAnyCount += 1;
      }
      ts.forEachChild(node, visit);
    }
    visit(sf);

    // Hard check: no `as any`
    if (asAnyCount > 0) {
      hardViolations.asAnyUsage.push(`${item.relPath} (${asAnyCount} 处 as any)`);
    }

    // Hard check: no `@ts-ignore` (check actual comments in code)
    const tsIgnoreMatches = code.match(/\/\/[^\n]*@ts-ignore\b|\/\*[\s\S]*?@ts-ignore\b[\s\S]*?\*\//gu);
    if (tsIgnoreMatches && tsIgnoreMatches.length > 0) {
      hardViolations.tsIgnoreUsage.push(`${item.relPath} (${tsIgnoreMatches.length} 处 @ts-ignore)`);
    }

    // Hard check: web direct fetch outside src/api/ and auth.store.ts
    if (item.pkg === "web-admin" && hasDirectFetch) {
      const wl = getWebLayer(repoRoot, item.fullPath);
      if (wl.layer !== "api" && !ALLOWED_WEB_DIRECT_FETCH_FILES.has(item.relPath)) {
        hardViolations.webDirectFetch.push(item.relPath);
      }
    }

    // Ratchet check: API forwardRef
    if (item.pkg === "api" && hasForwardRef) {
      ratcheted.apiForwardRefFiles.add(item.relPath);
    }

    // Ratchet check: API controller direct Prisma access
    if (item.pkg === "api" && item.relPath.endsWith(".controller.ts") && !ALLOWED_PRISMA_CONTROLLERS.has(item.relPath)) {
      const importsPrisma = imports.some(
        (imp) => imp.spec.includes("prisma.service") || imp.spec === "@prisma/client"
      );
      const referencesPrisma = /\bthis\.prisma\b|\bPrismaService\b/u.test(code);
      if (importsPrisma || referencesPrisma) {
        ratcheted.apiControllersUsingPrismaDirectly.add(item.relPath);
      }
    }

    for (const imp of imports) {
      const spec = imp.spec;

      // Hard check: shared-domain purity
      if (item.pkg === "shared-domain") {
        const forbiddenPkg = FORBIDDEN_SHARED_DOMAIN_SPECIFIERS.some((rx) => rx.test(spec));
        const escapesPackage =
          spec.includes("services/api") ||
          spec.includes("apps/web-admin") ||
          (spec.startsWith(".") &&
            !toPosix(path.resolve(path.dirname(item.fullPath), spec)).startsWith(
              toPosix(path.join(repoRoot, "packages/shared-domain/src"))
            ));
        if (forbiddenPkg || escapesPackage) {
          hardViolations.sharedDomainPurity.push(`${item.relPath} -> ${spec}`);
        }
      }

      // Hard check: cross-package bypass
      if (item.pkg === "web-admin" || item.pkg === "api") {
        const resolvedForBypass = spec.startsWith(".")
          ? toPosix(path.relative(repoRoot, path.resolve(path.dirname(item.fullPath), spec)))
          : spec;
        const hitsOtherApp =
          (item.pkg === "web-admin" &&
            (resolvedForBypass.startsWith("services/api/") || resolvedForBypass.startsWith("packages/shared-domain/"))) ||
          (item.pkg === "api" &&
            (resolvedForBypass.startsWith("apps/web-admin/") || resolvedForBypass.startsWith("packages/shared-domain/")));
        if (hitsOtherApp) {
          hardViolations.crossPackageBypass.push(`${item.relPath} -> ${spec}`);
        }
      }

      const targetFull = resolveRelativeImport(item.fullPath, spec, knownFilesSet);
      if (!targetFull) continue;
      const targetRel = toPosix(path.relative(repoRoot, targetFull));

      if (item.pkg === "shared-domain" && targetRel.startsWith("packages/shared-domain/src/")) {
        sharedAllAdj.get(item.relPath).add(targetRel);
      } else if (item.pkg === "api" && targetRel.startsWith("services/api/src/")) {
        if (!imp.isTypeOnly) {
          apiRuntimeAdj.get(item.relPath).add(targetRel);
        }
        const fromDom = getApiDomain(repoRoot, item.fullPath);
        const toDom = getApiDomain(repoRoot, targetFull);
        if (
          fromDom !== toDom &&
          fromDom !== "__root__" &&
          toDom !== "__root__" &&
          targetRel.endsWith(".controller.ts") &&
          !item.relPath.endsWith(".module.ts")
        ) {
          ratcheted.apiCrossModuleControllerImports.add(`${item.relPath} -> ${targetRel}`);
        }
      } else if (item.pkg === "web-admin" && targetRel.startsWith("apps/web-admin/src/")) {
        const fromLayer = getWebLayer(repoRoot, item.fullPath);
        const toLayer = getWebLayer(repoRoot, targetFull);

        // Hard check: src/api/** and src/stores/** must never import pages or components
        if (
          (fromLayer.layer === "api" || fromLayer.layer === "stores") &&
          (toLayer.layer === "pages" || toLayer.layer === "components")
        ) {
          hardViolations.webApiOrStoreUiImport.push(`${item.relPath} -> ${targetRel}`);
        }

        // Ratchet check: lower layers importing higher layers
        const isUpwardLayerImport =
          (fromLayer.layer === "api" && (toLayer.layer === "routes" || toLayer.layer === "app")) ||
          ((fromLayer.layer === "auth" || fromLayer.layer === "lib") &&
            (toLayer.layer === "pages" ||
              toLayer.layer === "components" ||
              toLayer.layer === "routes" ||
              toLayer.layer === "app")) ||
          (fromLayer.layer === "components" && toLayer.layer === "pages");

        if (isUpwardLayerImport) {
          ratcheted.webLowerLayerUpwardImports.add(`${item.relPath} -> ${targetRel}`);
        }

        // Ratchet check: cross-page-domain imports
        if (
          fromLayer.layer === "pages" &&
          toLayer.layer === "pages" &&
          fromLayer.domain !== toLayer.domain &&
          fromLayer.domain !== "__pages_root__" &&
          toLayer.domain !== "__pages_root__"
        ) {
          ratcheted.webCrossPageDomainImports.add(`${item.relPath} -> ${targetRel}`);
        }

        if (!imp.isTypeOnly) {
          webRuntimeAdj.get(item.relPath).add(targetRel);
        }
      }
    }
  }

  hardViolations.sharedDomainCycles = findStronglyConnectedCycles(sharedAllAdj).map((c) => c.join(" <-> "));
  hardViolations.apiControllerUnsafeInput = collectControllerUnsafeInputs(ts, repoRoot, prodFiles);
  const controllerAuthBoundaries = collectControllerAuthBoundaries(ts, repoRoot, prodFiles);
  hardViolations.apiControllerMissingAuth = controllerAuthBoundaries.missingAuthViolations;
  hardViolations.apiLegacyPositionDecoratorUsage = controllerAuthBoundaries.legacyPositionViolations;
  ratcheted.apiRuntimeCycles = findStronglyConnectedCycles(apiRuntimeAdj);
  ratcheted.webRuntimeCycles = findStronglyConnectedCycles(webRuntimeAdj);

  return {
    scannedProductionFiles: prodFiles.length,
    hardViolations,
    observed: {
      webLowerLayerUpwardImports: [...ratcheted.webLowerLayerUpwardImports].sort(),
      webCrossPageDomainImports: [...ratcheted.webCrossPageDomainImports].sort(),
      apiControllersUsingPrismaDirectly: [...ratcheted.apiControllersUsingPrismaDirectly].sort(),
      apiCrossModuleControllerImports: [...ratcheted.apiCrossModuleControllerImports].sort(),
      apiForwardRefFiles: [...ratcheted.apiForwardRefFiles].sort(),
      apiRuntimeCycles: ratcheted.apiRuntimeCycles,
      webRuntimeCycles: ratcheted.webRuntimeCycles
    }
  };
}

export function buildBaselineDocument(observed) {
  return {
    schemaVersion: 1,
    description:
      "架构与模块依赖边界存量棘轮基线：只许减、不许增。任何新增违规会阻断 CI；清理存量后运行 pnpm check:architecture-boundaries:update-baseline 收紧基线。",
    ratchets: {
      webLowerLayerUpwardImports: observed.webLowerLayerUpwardImports,
      webCrossPageDomainImports: observed.webCrossPageDomainImports,
      apiControllersUsingPrismaDirectly: observed.apiControllersUsingPrismaDirectly,
      apiCrossModuleControllerImports: observed.apiCrossModuleControllerImports,
      apiForwardRefFiles: observed.apiForwardRefFiles,
      apiRuntimeCycles: observed.apiRuntimeCycles,
      webRuntimeCycles: observed.webRuntimeCycles
    }
  };
}

/**
 * 将扫描结果与基线比对，输出阻断级错误（failures）与可收紧提示（shrinkable）。
 */
export function evaluateAgainstBaseline(scanResult, baselineDoc) {
  const failures = [];
  const shrinkable = [];

  const hardLabels = [
    ["crossPackageBypass", "跨包越权导入（禁止绕过 @jiangkong/shared-domain 直接互引源码）"],
    ["sharedDomainPurity", "shared-domain 纯净度违规（禁止引入框架/运行时依赖）"],
    ["sharedDomainCycles", "shared-domain 循环依赖（必须保持 0）"],
    ["webDirectFetch", "前端页面/组件禁止直接调用 fetch（请统一封装到 apps/web-admin/src/api/）"],
    ["webApiOrStoreUiImport", "前端 api/ 或 stores/ 禁止反向导入 pages/ 或 components/"],
    ["asAnyUsage", "生产源码禁止使用 `as any`"],
    ["tsIgnoreUsage", "生产源码禁止使用 `@ts-ignore`"],
    ["apiControllerUnsafeInput", "控制器 @Body()/整对象 @Query() 禁止绕过 ValidationPipe（必须使用值导入的已装饰运行时 DTO class）"],
    ["apiControllerMissingAuth", "生产控制器路由必须显式声明权限装饰器（@Public / @RequireGlobalPositions / @RequireScopedPositions / @RequireProjectRole / @ServiceScopedAuth）"],
    ["apiLegacyPositionDecoratorUsage", "生产源码禁止新增或残留旧 @RequirePositions / @UseAnyProjectPositionScope / 裸 SetMetadata 权限绕过"]
  ];

  for (const [key, label] of hardLabels) {
    for (const item of scanResult.hardViolations[key] ?? []) {
      failures.push(`[硬红线/${key}] ${label}: ${item}`);
    }
  }

  const ratchets = baselineDoc?.ratchets ?? {};
  const listRatchets = [
    ["webLowerLayerUpwardImports", "前端底层目录禁止向上导入高层目录（api/auth/lib/components）"],
    ["webCrossPageDomainImports", "前端页面禁止跨业务域互引（请抽到 src/lib 或 src/components）"],
    ["apiControllersUsingPrismaDirectly", "后端业务 Controller 禁止直连 PrismaService（请下沉到 Service）"],
    ["apiCrossModuleControllerImports", "后端禁止跨模块直接导入其他模块的 Controller"],
    ["apiForwardRefFiles", "后端禁止新增 forwardRef 循环依赖补丁"]
  ];

  for (const [key, label] of listRatchets) {
    const allowed = new Set(ratchets[key] ?? []);
    const actual = new Set(scanResult.observed[key] ?? []);
    for (const entry of actual) {
      if (!allowed.has(entry)) {
        failures.push(`[新增越界/${key}] ${label}: ${entry}`);
      }
    }
    for (const entry of allowed) {
      if (!actual.has(entry)) {
        shrinkable.push(`[可收紧/${key}] 已消除历史条目: ${entry}`);
      }
    }
  }

  const cycleRatchets = [
    ["apiRuntimeCycles", "后端生产源码禁止新增运行时循环依赖或向旧环卷入新文件"],
    ["webRuntimeCycles", "前端生产源码禁止新增运行时循环依赖或向旧环卷入新文件"]
  ];

  for (const [key, label] of cycleRatchets) {
    const baselineCycles = (ratchets[key] ?? []).map((cycle) => new Set(cycle));
    const actualCycles = scanResult.observed[key] ?? [];
    const matchedBaselineIdx = new Set();

    for (const cycle of actualCycles) {
      const matchIdx = baselineCycles.findIndex((bSet) => cycle.every((file) => bSet.has(file)));
      if (matchIdx === -1) {
        failures.push(`[新增循环/${key}] ${label}: ${cycle.join(" <-> ")}`);
      } else {
        matchedBaselineIdx.add(matchIdx);
        if (cycle.length < baselineCycles[matchIdx].size) {
          shrinkable.push(
            `[可收紧/${key}] 循环闭环已缩小 (${baselineCycles[matchIdx].size} -> ${cycle.length}): ${cycle.join(" <-> ")}`
          );
        }
      }
    }

    for (let i = 0; i < baselineCycles.length; i += 1) {
      if (!matchedBaselineIdx.has(i)) {
        shrinkable.push(`[可收紧/${key}] 历史循环闭环已完全消除: ${[...baselineCycles[i]].sort().join(" <-> ")}`);
      }
    }
  }

  return { failures, shrinkable };
}

function main() {
  const args = new Set(process.argv.slice(2));
  const rootArgIdx = process.argv.indexOf("--root");
  const repoRoot = rootArgIdx >= 0 ? path.resolve(process.argv[rootArgIdx + 1]) : DEFAULT_ROOT;
  const baselineArgIdx = process.argv.indexOf("--baseline");
  const baselinePath =
    baselineArgIdx >= 0
      ? path.resolve(process.argv[baselineArgIdx + 1])
      : path.join(repoRoot, DEFAULT_BASELINE_REL);

  const scanResult = scanArchitectureBoundaries(repoRoot);

  if (args.has("--update-baseline")) {
    const doc = buildBaselineDocument(scanResult.observed);
    fs.writeFileSync(baselinePath, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
    console.log(
      `已刷新架构边界基线 ${path.relative(repoRoot, baselinePath)}（扫描 ${scanResult.scannedProductionFiles} 个生产源码文件）`
    );
    return;
  }

  if (!fs.existsSync(baselinePath)) {
    console.error(`架构边界基线文件不存在: ${baselinePath}`);
    process.exit(1);
  }

  const baselineDoc = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
  if (baselineDoc.schemaVersion !== 1 || typeof baselineDoc.ratchets !== "object" || baselineDoc.ratchets === null) {
    console.error("架构边界基线文件格式不正确");
    process.exit(1);
  }

  const evaluation = evaluateAgainstBaseline(scanResult, baselineDoc);

  if (args.has("--json")) {
    console.log(
      JSON.stringify(
        {
          scannedProductionFiles: scanResult.scannedProductionFiles,
          failures: evaluation.failures,
          shrinkable: evaluation.shrinkable
        },
        null,
        2
      )
    );
  }

  if (evaluation.failures.length > 0) {
    if (!args.has("--json")) {
      console.error(`架构边界检查失败（共 ${evaluation.failures.length} 项违规）：`);
      for (const line of evaluation.failures) console.error(`  - ${line}`);
    }
    process.exit(1);
  }

  if (args.has("--strict-baseline") && evaluation.shrinkable.length > 0) {
    if (!args.has("--json")) {
      console.error(`基线存在 ${evaluation.shrinkable.length} 项已消除的历史记录，请运行更新脚本收紧基线：`);
      for (const line of evaluation.shrinkable) console.error(`  - ${line}`);
    }
    process.exit(1);
  }

  if (!args.has("--json")) {
    console.log(
      `架构与模块边界检查通过（扫描 ${scanResult.scannedProductionFiles} 个生产源码文件，0 项新增违规）`
    );
    if (evaluation.shrinkable.length > 0) {
      console.log(
        `提示：有 ${evaluation.shrinkable.length} 项历史记录已消除，可运行 pnpm check:architecture-boundaries:update-baseline 收紧基线。`
      );
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
