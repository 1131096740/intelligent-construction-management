import { createRequire } from "node:module";
import gate334 from "../../services/api/prisma/dynamic-gate-334.cjs";
import gate346 from "../../services/api/prisma/dynamic-gate-346.cjs";
import gate349 from "../../services/api/prisma/dynamic-gate-349.cjs";
import gate352 from "../../services/api/prisma/dynamic-gate-352.cjs";
import gate353 from "../../services/api/prisma/dynamic-gate-353.cjs";

const requireFromApiWorkspace = createRequire(
  new URL("../../services/api/package.json", import.meta.url)
);
const ts = requireFromApiWorkspace("typescript");

const EXPECTED_MAINLINE_COUNT = 15;
const REQUIRED_ASPECTS = Object.freeze([
  "amount_integrity",
  "subject_isolation",
  "source_traceability",
  "authorization",
  "external_reconciliation"
]);
const REQUIRED_RELEASE_CHECKS = Object.freeze([
  "workspace-test",
  "business-errors-and-operations-safety",
  "release-manifests",
  "exact-sha-postgresql-16",
  "playwright-p0",
  "playwright-rc06-mock"
]);
const BROWSER_MAINLINE_IDS = new Set([
  "POL21-MAINLINE-04",
  "POL21-MAINLINE-06",
  "POL21-MAINLINE-08",
  "POL21-MAINLINE-10",
  "POL21-MAINLINE-13",
  "POL21-MAINLINE-14",
  "POL21-MAINLINE-15"
]);

function normalizedStatement(value) {
  return typeof value === "string"
    ? value.trim().replace(/[；。]$/u, "")
    : "";
}

function isTestRegistrar(node, aliases = new Set()) {
  if (ts.isParenthesizedExpression(node)) {
    return isTestRegistrar(node.expression, aliases);
  }
  if (ts.isIdentifier(node)) {
    return node.text === "it" || node.text === "test" || aliases.has(node.text);
  }
  if (ts.isPropertyAccessExpression(node)) {
    return (
      ["skip", "only", "todo", "concurrent", "each"].includes(
        node.name.text
      ) && isTestRegistrar(node.expression, aliases)
    );
  }
  if (ts.isCallExpression(node)) {
    return isTestRegistrar(node.expression, aliases);
  }
  if (ts.isConditionalExpression(node)) {
    return (
      isTestRegistrar(node.whenTrue, aliases) &&
      isTestRegistrar(node.whenFalse, aliases)
    );
  }
  return false;
}

export function extractRegisteredTestNames(source) {
  if (typeof source !== "string") return new Set();
  const sourceFile = ts.createSourceFile(
    "pol21-evidence.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );
  const names = new Set();
  const declarations = [];
  function collectDeclarations(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    ) {
      declarations.push(node);
    }
    ts.forEachChild(node, collectDeclarations);
  }
  collectDeclarations(sourceFile);
  const aliases = new Set();
  let changed = true;
  while (changed) {
    changed = false;
    for (const declaration of declarations) {
      if (
        !aliases.has(declaration.name.text) &&
        isTestRegistrar(declaration.initializer, aliases)
      ) {
        aliases.add(declaration.name.text);
        changed = true;
      }
    }
  }
  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      isTestRegistrar(node.expression, aliases)
    ) {
      const name = node.arguments[0];
      if (
        name &&
        (ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name))
      ) {
        names.add(name.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return names;
}

export function extractSection28Mainlines(specificationSource) {
  if (typeof specificationSource !== "string") return [];
  const section = specificationSource.match(
    /## 28\. 业务验收主线([\s\S]*?)(?=\n## 29\.)/u
  )?.[1];
  if (!section) return [];
  return [...section.matchAll(/^\s*(\d{1,2})\.\s+(.+?)\s*$/gmu)]
    .sort((left, right) => Number(left[1]) - Number(right[1]))
    .map((match) => normalizedStatement(match[2]));
}

export function inspectPol21CrossDomainAcceptance({
  manifest,
  dynamicGateManifest,
  releaseChecks,
  specificationSource,
  evidenceSources = {}
}) {
  const blockers = [];
  const mainlines = Array.isArray(manifest?.mainlines)
    ? manifest.mainlines
    : [];
  const specificationMainlines = extractSection28Mainlines(specificationSource);
  const knownGroups = new Map(
    (dynamicGateManifest?.coveredGroups ?? []).map((group) => [group.id, group])
  );
  const knownReleaseChecks = new Set(releaseChecks ?? []);
  const registeredTestNames = new Map();

  if (manifest?.schemaVersion !== 1 || manifest?.specSection !== 28) {
    blockers.push("POL21_MANIFEST_IDENTITY_INVALID");
  }
  if (
    mainlines.length !== EXPECTED_MAINLINE_COUNT ||
    specificationMainlines.length !== EXPECTED_MAINLINE_COUNT
  ) {
    blockers.push("POL21_MAINLINE_COUNT_INVALID");
  }
  if (
    dynamicGateManifest?.inventory?.remainingFiles !== 0 ||
    dynamicGateManifest?.inventory?.remainingTests !== 0
  ) {
    blockers.push("POL21_DYNAMIC_INVENTORY_INCOMPLETE");
  }
  const migrationCount = dynamicGateManifest?.migrationBaseline?.expectedDirectoryCount;
  if (migrationCount === 346 || migrationCount === 349 || migrationCount === 352 || migrationCount === 353 || migrationCount === 354 || migrationCount === 355 || migrationCount === 356 || migrationCount === 358 || migrationCount === 359 || migrationCount === 360 || migrationCount === 361 || migrationCount === 362 || migrationCount === 363 || migrationCount === 364 || migrationCount === 365 || migrationCount === 366 || migrationCount === 367 || migrationCount === 368 || migrationCount === 369 || migrationCount === 370 || migrationCount === 371 || migrationCount === 372 || migrationCount === 373 || migrationCount === 374 || migrationCount === 375 || migrationCount === 376 || migrationCount === 377 || migrationCount === 378 || migrationCount === 379 || migrationCount === 380 || migrationCount === 381 || migrationCount === 382 || migrationCount === 383 || migrationCount === 384 || migrationCount === 385 || migrationCount === 386 || migrationCount === 387 || migrationCount === 388 || migrationCount === 389 || migrationCount === 390 || migrationCount === 391 || migrationCount === 392 || migrationCount === 393 || migrationCount === 394 || migrationCount === 395 || migrationCount === 396 || migrationCount === 397 || migrationCount === 398 || migrationCount === 399 || migrationCount === 400 || migrationCount === 401 || migrationCount === 402 || migrationCount === 403 || migrationCount === 404 || migrationCount === 405 || migrationCount === 406 || migrationCount === 407 || migrationCount === 408 || migrationCount === 409 || migrationCount === 410 || migrationCount === 411 || migrationCount === 412 || migrationCount === 413 || migrationCount === 414 || migrationCount === 415 || migrationCount === 416 || migrationCount === 417 || migrationCount === 418 || migrationCount === 419 || migrationCount === 420 || migrationCount === 421 || migrationCount === 422 || migrationCount === 423 || migrationCount === 424 || migrationCount === 425 || migrationCount === 426 || migrationCount === 427 || migrationCount === 428 || migrationCount === 429 || migrationCount === 430) {
    const { matchesBaseline, unadmittedGroups } = migrationCount === 430
      ? { matchesBaseline: gate353.matchesBaseline430, unadmittedGroups: gate353.unadmittedGroups430 }
      : migrationCount === 429
      ? { matchesBaseline: gate353.matchesBaseline429, unadmittedGroups: gate353.unadmittedGroups429 }
      : migrationCount === 428
      ? { matchesBaseline: gate353.matchesBaseline428, unadmittedGroups: gate353.unadmittedGroups428 }
      : migrationCount === 427
      ? { matchesBaseline: gate353.matchesBaseline427, unadmittedGroups: gate353.unadmittedGroups427 }
      : migrationCount === 426
      ? { matchesBaseline: gate353.matchesBaseline426, unadmittedGroups: gate353.unadmittedGroups426 }
      : migrationCount === 425
      ? { matchesBaseline: gate353.matchesBaseline425, unadmittedGroups: gate353.unadmittedGroups425 }
      : migrationCount === 424
      ? { matchesBaseline: gate353.matchesBaseline424, unadmittedGroups: gate353.unadmittedGroups424 }
      : migrationCount === 423
      ? { matchesBaseline: gate353.matchesBaseline423, unadmittedGroups: gate353.unadmittedGroups423 }
      : migrationCount === 422
      ? { matchesBaseline: gate353.matchesBaseline422, unadmittedGroups: gate353.unadmittedGroups422 }
      : migrationCount === 421
      ? { matchesBaseline: gate353.matchesBaseline421, unadmittedGroups: gate353.unadmittedGroups421 }
      : migrationCount === 420
      ? { matchesBaseline: gate353.matchesBaseline420, unadmittedGroups: gate353.unadmittedGroups420 }
      : migrationCount === 419
      ? { matchesBaseline: gate353.matchesBaseline419, unadmittedGroups: gate353.unadmittedGroups419 }
      : migrationCount === 418
      ? { matchesBaseline: gate353.matchesBaseline418, unadmittedGroups: gate353.unadmittedGroups418 }
      : migrationCount === 417
      ? { matchesBaseline: gate353.matchesBaseline417, unadmittedGroups: gate353.unadmittedGroups417 }
      : migrationCount === 416
      ? { matchesBaseline: gate353.matchesBaseline416, unadmittedGroups: gate353.unadmittedGroups416 }
      : migrationCount === 415
      ? { matchesBaseline: gate353.matchesBaseline415, unadmittedGroups: gate353.unadmittedGroups415 }
      : migrationCount === 414
      ? { matchesBaseline: gate353.matchesBaseline414, unadmittedGroups: gate353.unadmittedGroups414 }
      : migrationCount === 413
      ? { matchesBaseline: gate353.matchesBaseline413, unadmittedGroups: gate353.unadmittedGroups413 }
      : migrationCount === 412
      ? { matchesBaseline: gate353.matchesBaseline412, unadmittedGroups: gate353.unadmittedGroups412 }
      : migrationCount === 411
      ? { matchesBaseline: gate353.matchesBaseline411, unadmittedGroups: gate353.unadmittedGroups411 }
      : migrationCount === 410
      ? { matchesBaseline: gate353.matchesBaseline410, unadmittedGroups: gate353.unadmittedGroups410 }
      : migrationCount === 409
      ? { matchesBaseline: gate353.matchesBaseline409, unadmittedGroups: gate353.unadmittedGroups409 }
      : migrationCount === 408
      ? { matchesBaseline: gate353.matchesBaseline408, unadmittedGroups: gate353.unadmittedGroups408 }
      : migrationCount === 407
      ? { matchesBaseline: gate353.matchesBaseline407, unadmittedGroups: gate353.unadmittedGroups407 }
      : migrationCount === 406
      ? { matchesBaseline: gate353.matchesBaseline406, unadmittedGroups: gate353.unadmittedGroups406 }
      : migrationCount === 405
      ? { matchesBaseline: gate353.matchesBaseline405, unadmittedGroups: gate353.unadmittedGroups405 }
      : migrationCount === 404
      ? { matchesBaseline: gate353.matchesBaseline404, unadmittedGroups: gate353.unadmittedGroups404 }
      : migrationCount === 403
      ? { matchesBaseline: gate353.matchesBaseline403, unadmittedGroups: gate353.unadmittedGroups403 }
      : migrationCount === 402
      ? { matchesBaseline: gate353.matchesBaseline402, unadmittedGroups: gate353.unadmittedGroups402 }
      : migrationCount === 401
      ? { matchesBaseline: gate353.matchesBaseline401, unadmittedGroups: gate353.unadmittedGroups401 }
      : migrationCount === 400
      ? { matchesBaseline: gate353.matchesBaseline400, unadmittedGroups: gate353.unadmittedGroups400 }
      : migrationCount === 399
      ? { matchesBaseline: gate353.matchesBaseline399, unadmittedGroups: gate353.unadmittedGroups399 }
      : migrationCount === 398
      ? { matchesBaseline: gate353.matchesBaseline398, unadmittedGroups: gate353.unadmittedGroups398 }
      : migrationCount === 397
      ? { matchesBaseline: gate353.matchesBaseline397, unadmittedGroups: gate353.unadmittedGroups397 }
      : migrationCount === 396
      ? { matchesBaseline: gate353.matchesBaseline396, unadmittedGroups: gate353.unadmittedGroups396 }
      : migrationCount === 395
      ? { matchesBaseline: gate353.matchesBaseline395, unadmittedGroups: gate353.unadmittedGroups395 }
      : migrationCount === 394
      ? { matchesBaseline: gate353.matchesBaseline394, unadmittedGroups: gate353.unadmittedGroups394 }
      : migrationCount === 393
      ? { matchesBaseline: gate353.matchesBaseline393, unadmittedGroups: gate353.unadmittedGroups393 }
      : migrationCount === 392
      ? { matchesBaseline: gate353.matchesBaseline392, unadmittedGroups: gate353.unadmittedGroups392 }
      : migrationCount === 391
      ? { matchesBaseline: gate353.matchesBaseline391, unadmittedGroups: gate353.unadmittedGroups391 }
      : migrationCount === 390
      ? { matchesBaseline: gate353.matchesBaseline390, unadmittedGroups: gate353.unadmittedGroups390 }
      : migrationCount === 389
      ? { matchesBaseline: gate353.matchesBaseline389, unadmittedGroups: gate353.unadmittedGroups389 }
      : migrationCount === 388
      ? { matchesBaseline: gate353.matchesBaseline388, unadmittedGroups: gate353.unadmittedGroups388 }
      : migrationCount === 387
      ? { matchesBaseline: gate353.matchesBaseline387, unadmittedGroups: gate353.unadmittedGroups387 }
      : migrationCount === 386
      ? { matchesBaseline: gate353.matchesBaseline386, unadmittedGroups: gate353.unadmittedGroups386 }
      : migrationCount === 385
      ? { matchesBaseline: gate353.matchesBaseline385, unadmittedGroups: gate353.unadmittedGroups385 }
      : migrationCount === 384
      ? { matchesBaseline: gate353.matchesBaseline384, unadmittedGroups: gate353.unadmittedGroups384 }
      : migrationCount === 383
      ? { matchesBaseline: gate353.matchesBaseline383, unadmittedGroups: gate353.unadmittedGroups383 }
      : migrationCount === 382
      ? { matchesBaseline: gate353.matchesBaseline382, unadmittedGroups: gate353.unadmittedGroups382 }
      : migrationCount === 381
      ? { matchesBaseline: gate353.matchesBaseline381, unadmittedGroups: gate353.unadmittedGroups381 }
      : migrationCount === 380
      ? { matchesBaseline: gate353.matchesBaseline380, unadmittedGroups: gate353.unadmittedGroups380 }
      : migrationCount === 379
      ? { matchesBaseline: gate353.matchesBaseline379, unadmittedGroups: gate353.unadmittedGroups379 }
      : migrationCount === 378
      ? { matchesBaseline: gate353.matchesBaseline378, unadmittedGroups: gate353.unadmittedGroups378 }
      : migrationCount === 377
      ? { matchesBaseline: gate353.matchesBaseline377, unadmittedGroups: gate353.unadmittedGroups377 }
      : migrationCount === 376
      ? { matchesBaseline: gate353.matchesBaseline376, unadmittedGroups: gate353.unadmittedGroups376 }
      : migrationCount === 375
      ? { matchesBaseline: gate353.matchesBaseline375, unadmittedGroups: gate353.unadmittedGroups375 }
      : migrationCount === 374
      ? { matchesBaseline: gate353.matchesBaseline374, unadmittedGroups: gate353.unadmittedGroups374 }
      : migrationCount === 373
      ? { matchesBaseline: gate353.matchesBaseline373, unadmittedGroups: gate353.unadmittedGroups373 }
      : migrationCount === 372
      ? { matchesBaseline: gate353.matchesBaseline372, unadmittedGroups: gate353.unadmittedGroups372 }
      : migrationCount === 371
      ? { matchesBaseline: gate353.matchesBaseline371, unadmittedGroups: gate353.unadmittedGroups371 }
      : migrationCount === 370
      ? { matchesBaseline: gate353.matchesBaseline370, unadmittedGroups: gate353.unadmittedGroups370 }
      : migrationCount === 369
      ? { matchesBaseline: gate353.matchesBaseline369, unadmittedGroups: gate353.unadmittedGroups369 }
      : migrationCount === 368
      ? { matchesBaseline: gate353.matchesBaseline368, unadmittedGroups: gate353.unadmittedGroups368 }
      : migrationCount === 367
      ? { matchesBaseline: gate353.matchesBaseline367, unadmittedGroups: gate353.unadmittedGroups367 }
      : migrationCount === 366
      ? { matchesBaseline: gate353.matchesBaseline366, unadmittedGroups: gate353.unadmittedGroups366 }
      : migrationCount === 365
      ? { matchesBaseline: gate353.matchesBaseline365, unadmittedGroups: gate353.unadmittedGroups365 }
      : migrationCount === 364
      ? { matchesBaseline: gate353.matchesBaseline364, unadmittedGroups: gate353.unadmittedGroups364 }
      : migrationCount === 363
      ? { matchesBaseline: gate353.matchesBaseline363, unadmittedGroups: gate353.unadmittedGroups363 }
      : migrationCount === 362
      ? { matchesBaseline: gate353.matchesBaseline362, unadmittedGroups: gate353.unadmittedGroups362 }
      : migrationCount === 361
      ? { matchesBaseline: gate353.matchesBaseline361, unadmittedGroups: gate353.unadmittedGroups361 }
      : migrationCount === 360
      ? { matchesBaseline: gate353.matchesBaseline360, unadmittedGroups: gate353.unadmittedGroups360 }
      : migrationCount === 359
      ? { matchesBaseline: gate353.matchesBaseline359, unadmittedGroups: gate353.unadmittedGroups359 }
      : migrationCount === 358
      ? { matchesBaseline: gate353.matchesBaseline358, unadmittedGroups: gate353.unadmittedGroups358 }
      : migrationCount === 356
      ? { matchesBaseline: gate353.matchesBaseline356, unadmittedGroups: gate353.unadmittedGroups356 }
      : migrationCount === 355
      ? { matchesBaseline: gate353.matchesBaseline355, unadmittedGroups: gate353.unadmittedGroups355 }
      : migrationCount === 354
      ? { matchesBaseline: gate353.matchesBaseline354, unadmittedGroups: gate353.unadmittedGroups354 }
      : migrationCount === 353
      ? { matchesBaseline: gate353.matchesBaseline353, unadmittedGroups: gate353.unadmittedGroups353 }
      : migrationCount === 352
      ? { matchesBaseline: gate352.matchesBaseline352, unadmittedGroups: gate352.unadmittedGroups352 }
      : migrationCount === 349
      ? { matchesBaseline: gate349.matchesBaseline349, unadmittedGroups: gate349.unadmittedGroups349 }
      : { matchesBaseline: gate346.matchesBaseline346, unadmittedGroups: gate346.unadmittedGroups346 };
    const groups = dynamicGateManifest.coveredGroups ?? [];
    const manualIds = new Set(["enterprise_task01_entry", "task426_sealed_project_chain"]);
    const invalid353Classification = migrationCount >= 353 && (
      groups.filter(group => !manualIds.has(group.id)).length !== (migrationCount >= 424 ? 31 : migrationCount >= 356 ? 47 : 46) ||
      new Set(groups.map(group => group.id)).size !== groups.length ||
      groups.some(group => manualIds.has(group.id)
        ? group.ciExecution !== "manual-only" || group.executionStatus !== "NOT_EXECUTED"
        : group.ciExecution !== undefined && group.ciExecution !== "automatic") ||
      [...manualIds].some(id => !groups.some(group => group.id === id))
    );
    if (!matchesBaseline(dynamicGateManifest.migrationBaseline) || invalid353Classification ||
        unadmittedGroups(dynamicGateManifest.coveredGroups ?? []).length ||
        (migrationCount < 424 ? !knownGroups.has(gate334.historicalTakeoverGroup) : !knownGroups.has("contract_simple_takeover")) ||
        !knownGroups.has("line_a_real_db")) {
      blockers.push("POL21_DYNAMIC_FORWARD_ADMISSION_INCOMPLETE");
    }
  } else if (migrationCount > 334) {
    blockers.push("POL21_DYNAMIC_FORWARD_ADMISSION_INCOMPLETE");
  } else if (migrationCount === 334) {
    const unadmitted = gate334.unadmittedGroups334(dynamicGateManifest.coveredGroups ?? []);
    if (unadmitted.length || !knownGroups.has(gate334.historicalTakeoverGroup) ||
        !knownGroups.has("line_a_real_db")) {
      blockers.push("POL21_DYNAMIC_334_ADMISSION_INCOMPLETE");
    }
  }
  const declaredRequiredChecks = new Set(
    manifest?.requiredReleaseChecks ?? []
  );
  for (const check of REQUIRED_RELEASE_CHECKS) {
    if (!declaredRequiredChecks.has(check) || !knownReleaseChecks.has(check)) {
      blockers.push(`POL21_REQUIRED_RELEASE_CHECK_MISSING:${check}`);
    }
  }

  for (let index = 0; index < EXPECTED_MAINLINE_COUNT; index += 1) {
    const mainline = mainlines[index];
    if (!mainline) continue;
    const expectedId = `POL21-MAINLINE-${String(index + 1).padStart(2, "0")}`;
    if (mainline.id !== expectedId) {
      blockers.push(`POL21_MAINLINE_ID_INVALID:${expectedId}`);
    }
    if (
      normalizedStatement(mainline.statement) !== specificationMainlines[index]
    ) {
      blockers.push(`POL21_MAINLINE_STATEMENT_DRIFT:${expectedId}`);
    }
    const aspectEvidence = manifest?.aspectEvidenceByMainline?.[expectedId];
    const evidenceCatalog = manifest?.evidenceCatalog ?? {};
    if (
      aspectEvidence === null ||
      typeof aspectEvidence !== "object" ||
      Array.isArray(aspectEvidence) ||
      Object.keys(aspectEvidence).length !== REQUIRED_ASPECTS.length ||
      REQUIRED_ASPECTS.some(
        (aspect) =>
          !Array.isArray(aspectEvidence[aspect]) ||
          aspectEvidence[aspect].length === 0
      )
    ) {
      blockers.push(`POL21_MAINLINE_ASPECTS_INCOMPLETE:${expectedId}`);
    } else {
      for (const aspect of REQUIRED_ASPECTS) {
        for (const evidenceId of aspectEvidence[aspect]) {
          const evidence = evidenceCatalog[evidenceId];
          const group = knownGroups.get(evidence?.groupId);
          const testFiles = new Set(
            (group?.testFiles ?? []).map((testFile) => testFile.path)
          );
          if (
            !Array.isArray(mainline.dynamicGroups) ||
            !mainline.dynamicGroups.includes(evidence?.groupId) ||
            !testFiles.has(evidence?.testFile)
          ) {
            blockers.push(
              `POL21_ASPECT_TEST_NOT_IN_GROUP:${expectedId}:${aspect}:${evidence?.testFile ?? evidenceId}`
            );
            continue;
          }
          const evidenceSource = evidenceSources[evidence.testFile];
          if (
            typeof evidenceSource === "string" &&
            !registeredTestNames.has(evidence.testFile)
          ) {
            registeredTestNames.set(
              evidence.testFile,
              extractRegisteredTestNames(evidenceSource)
            );
          }
          if (
            typeof evidence.testName !== "string" ||
            evidence.testName.length === 0 ||
            typeof evidenceSource !== "string" ||
            !registeredTestNames.get(evidence.testFile)?.has(evidence.testName)
          ) {
            blockers.push(
              `POL21_ASPECT_TEST_NAME_MISSING:${expectedId}:${aspect}:${evidence?.testName ?? "missing"}`
            );
          }
        }
      }
    }
    if (!Array.isArray(mainline.dynamicGroups) || mainline.dynamicGroups.length === 0) {
      blockers.push(`POL21_MAINLINE_DYNAMIC_EVIDENCE_MISSING:${expectedId}`);
      continue;
    }
    for (const groupId of mainline.dynamicGroups) {
      const group = knownGroups.get(groupId);
      if (
        group?.state !== "executable_local_runner" ||
        group?.ciExecution === "manual-only" ||
        !Number.isInteger(group.pendingTests) ||
        group.pendingTests < 1 ||
        !Array.isArray(group.testFiles) ||
        group.testFiles.length < 1
      ) {
        blockers.push(`POL21_DYNAMIC_GROUP_INVALID:${expectedId}:${groupId}`);
      }
    }
    const mainlineReleaseChecks = mainline.releaseChecks ?? [];
    if (!mainlineReleaseChecks.includes("exact-sha-postgresql-16")) {
      blockers.push(`POL21_MAINLINE_EXACT_SHA_EVIDENCE_MISSING:${expectedId}`);
    }
    if (
      BROWSER_MAINLINE_IDS.has(expectedId) &&
      !mainlineReleaseChecks.some((check) =>
        ["playwright-p0", "playwright-rc06-mock"].includes(check)
      )
    ) {
      blockers.push(`POL21_MAINLINE_BROWSER_EVIDENCE_MISSING:${expectedId}`);
    }
    for (const check of mainlineReleaseChecks) {
      if (!knownReleaseChecks.has(check)) {
        blockers.push(`POL21_RELEASE_CHECK_UNKNOWN:${expectedId}:${check}`);
      }
    }
  }

  return {
    status: blockers.length === 0 ? "ready" : "blocked",
    mainlineCount: mainlines.length,
    ...(migrationCount === 353 || migrationCount === 354 ? { manualOnlyNotExecuted: ["enterprise_task01_entry", "task426_sealed_project_chain"] } : {}),
    blockers
  };
}
