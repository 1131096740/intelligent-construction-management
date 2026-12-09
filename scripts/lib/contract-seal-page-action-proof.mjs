// Semantic page-action proof for V2 contract seal confirmation & lookup
// (`ContractSignedArchiveSection.vue` + `use-contract-signed-archive.ts`).
// Behavioral invariants (idempotency locks, stale-scope guards, error recovery)
// are covered by executable Vitest tests in `use-contract-signed-archive.test.ts`.

const web = "apps/web-admin/src";
export const SEAL_PAGE = `${web}/pages/contracts/ContractSignedArchiveSection.vue`;
export const SEAL_COMPOSABLE = `${web}/pages/contracts/use-contract-signed-archive.ts`;
export const SEAL_WRITE = "confirmContractSealV2";
const detailPage = `${web}/pages/contracts/ContractDetailPage.vue`;
const capabilityRead = "fetchContractDetail";
const sealActions = {
  "contract-seal-v2.confirm": ["t-dialog", "confirm", "submitSeal", "confirmSeal"],
  "contract-seal-v2.resume-original": ["t-dialog", "confirm", "submitSealContinue", "continueSeal"],
  "contract-seal-v2.lookup-original": ["t-button", "click", "querySeal", "querySeal"]
};
export const SEAL_ACTION_IDS = new Set(Object.keys(sealActions));
export const SEAL_WRITE_ACTION_IDS = new Set([
  "contract-seal-v2.confirm",
  "contract-seal-v2.resume-original"
]);

export function findUniqueWrapper(wrapperIndex, name, syntax, expectedNormalizedKey = null) {
  const matches = [];
  for (const wrapper of wrapperIndex.values()) {
    if (wrapper.name !== name) continue;
    if (expectedNormalizedKey) {
      const requests = syntax.normalizedMainRequests(wrapper);
      if (!requests.some(request => request.normalizedKey === expectedNormalizedKey)) continue;
    }
    matches.push(wrapper);
  }
  return matches.length === 1 ? matches[0] : null;
}

export function trustedSingleRouteWrapper(wrapper, key, nestRouteIndex, syntax, { transparent = false } = {}) {
  if (!wrapper) return false;
  if (transparent && wrapper.returnProvenance !== "transparent_main_response") return false;
  const requests = syntax.normalizedMainRequests(wrapper);
  if (requests.length !== 1 || requests[0].normalizedKey !== key) return false;
  const route = nestRouteIndex?.get(key);
  return Boolean(route && route.authentication === "authenticated" && route.isPublic === false);
}

export function namedBinding(symbols, name, syntax) {
  const bindings = syntax.topLevelScopeVariables(symbols.scopeManager, name);
  return bindings.length === 1 && !bindings[0].references.some(ref => ref.isWrite() && !ref.init)
    ? bindings[0]
    : null;
}

export function namedDefinition(symbols, name, syntax) {
  const binding = namedBinding(symbols, name, syntax);
  const definition = binding && syntax.uniqueIndexedNode(symbols.definitionsByBinding, binding);
  return definition ? { definition, binding } : null;
}

export function localDeclarator(symbols, name, syntax) {
  const binding = namedBinding(symbols, name, syntax);
  return binding && syntax.uniqueIndexedNode(symbols.declarationsByBinding, binding);
}

export function destructuredComposableCall(symbols, methodName, syntax) {
  let matched = false;
  syntax.walkEstree(symbols.ast, node => {
    if (matched || node.type !== "VariableDeclarator") return;
    if (node.id?.type !== "ObjectPattern") return;
    if (!syntax.callExpressionMatchesWrapper(node.init, { apiFile: SEAL_COMPOSABLE, name: "useContractSignedArchive" }, symbols)) return;
    if (node.id.properties.some(prop => prop.type === "Property" && !prop.computed && prop.key?.type === "Identifier" && prop.key.name === methodName)) {
      matched = true;
    }
  });
  return matched;
}

export function sectionInvokesComposableMethod(symbols, handlerName, methodName, syntax) {
  if (!destructuredComposableCall(symbols, methodName, syntax)) return false;
  if (handlerName === methodName) return true;
  const sectionHandler = namedDefinition(symbols, handlerName, syntax);
  if (!sectionHandler) return false;
  let callsMethod = false;
  syntax.walkEstree(sectionHandler.definition, node => {
    if (node.type === "CallExpression" && node.callee?.type === "Identifier" && node.callee.name === methodName) {
      callsMethod = true;
    }
  });
  return callsMethod;
}

export function proveContractSigningParent(context, syntax) {
  const ast = context.asts.get(detailPage);
  if (!ast) return false;
  const symbols = syntax.buildSymbolContext(ast, detailPage, context.sourceFileSet);
  const sectionImported = [...symbols.imports.values()].some(
    entry => entry.sourceFile === SEAL_PAGE
  );
  if (!sectionImported) return false;
  let sectionMounted = false;
  let completionHandlerName = null;
  syntax.walkEstree(ast.templateBody, node => {
    if (node.type !== "VElement") return;
    if (node.rawName !== "ContractSignedArchiveSection" && node.name !== "contract-signed-archive-section") return;
    const routeAttr = syntax.elementDirective(node, "bind", "route-contract-id") ??
      syntax.elementDirective(node, "bind", "routeContractId");
    if (!routeAttr?.value?.expression) return;
    sectionMounted = true;
    const completed = syntax.elementDirective(node, "on", "completed");
    if (completed?.value?.expression?.type === "Identifier") {
      completionHandlerName = completed.value.expression.name;
    }
  });
  if (!sectionMounted) return false;
  if (completionHandlerName) {
    const handler = namedDefinition(symbols, completionHandlerName, syntax);
    if (!handler) return false;
    let callsMutation = false;
    syntax.walkEstree(handler.definition, node => {
      if (callsMutation || node.type !== "CallExpression" || node.callee?.type !== "Identifier") return;
      const binding = symbols.scopeBindings?.get(node.callee);
      const imported = binding ? symbols.importsByBinding?.get(binding) : null;
      if (!imported) return;
      const target = context.wrapperIndex.get(syntax.wrapperIdentity(imported.sourceFile, imported.importedName));
      if (!target) return;
      if (syntax.normalizedMainRequests(target).some(req => !["GET", "HEAD"].includes(String(req.method ?? "").toUpperCase()))) {
        callsMutation = true;
      }
    });
    if (callsMutation) return false;
  }
  return true;
}

export function proveContractSealPageAction({ action, wrapper, context, syntax }) {
  const spec = sealActions[action.id];
  if (!spec || !context?.candidate) return null;
  const [element, event, handlerName, methodName] = spec;
  const readOnly = action.id === "contract-seal-v2.lookup-original";
  const expectedWrapperName = readOnly ? capabilityRead : SEAL_WRITE;
  if (
    action.sourceFile !== SEAL_PAGE ||
    action.usage !== "page_action" ||
    action.routePaths.length !== 1 ||
    action.routePaths[0] !== "/合同管理/:contractId" ||
    action.trigger.element !== element ||
    action.trigger.event !== event ||
    action.trigger.handler !== handlerName ||
    context.candidate.element !== element ||
    context.candidate.event !== event ||
    context.candidate.handler !== handlerName ||
    action.semantic !== (readOnly ? "read_only" : "business_write") ||
    action.capability.kind !== (readOnly ? "none" : "server_boolean") ||
    action.capability.source !== (readOnly ? "localStorage.sealIntent" : "v2Lifecycle.sealAction.eligible") ||
    action.wrappers.length !== 1 ||
    wrapper.name !== expectedWrapperName
  ) {
    return null;
  }

  const readWrapper = findUniqueWrapper(context.wrapperIndex, capabilityRead, syntax, "GET /contracts/:param");
  const writeWrapper = findUniqueWrapper(context.wrapperIndex, SEAL_WRITE, syntax, "POST /contracts/:param/seal-confirmation");
  if (
    !trustedSingleRouteWrapper(readWrapper, "GET /contracts/:param", context.nestRouteIndex, syntax, { transparent: true }) ||
    (!readOnly && !trustedSingleRouteWrapper(writeWrapper, "POST /contracts/:param/seal-confirmation", context.nestRouteIndex, syntax))
  ) {
    return null;
  }

  if (!sectionInvokesComposableMethod(context.symbols, handlerName, methodName, syntax)) return null;

  const composableAst = context.asts.get(SEAL_COMPOSABLE);
  if (!composableAst) return null;
  const composableSymbols = syntax.buildSymbolContext(composableAst, SEAL_COMPOSABLE, context.sourceFileSet);
  const factory = namedDefinition(composableSymbols, "useContractSignedArchive", syntax);
  const method = factory && syntax.localCallable(factory.definition, methodName, composableSymbols, true);
  if (!factory || !method) return null;

  const composableContext = { ...context, symbols: composableSymbols };
  const readCalls = syntax.importedWrapperCalls([factory.definition], readWrapper, composableContext);
  if (readCalls.length === 0) return null;

  if (readOnly) {
    const readSealFn = syntax.localCallable(factory.definition, "readSeal", composableSymbols, false);
    const lookupScope = [method.definition, ...(readSealFn ? [readSealFn.definition] : [])];
    if (writeWrapper && syntax.importedWrapperCalls(lookupScope, writeWrapper, composableContext).length > 0) {
      return null;
    }
    const archiveWrite = findUniqueWrapper(context.wrapperIndex, "archiveSignedContractV2", syntax);
    if (archiveWrite && syntax.importedWrapperCalls(lookupScope, archiveWrite, composableContext).length > 0) {
      return null;
    }
  } else {
    const writeCalls = syntax.importedWrapperCalls([factory.definition], writeWrapper, composableContext);
    if (writeCalls.length === 0) return null;
  }

  if (!proveContractSigningParent(context, syntax)) return null;

  return readOnly
    ? {
        kind: "seal_task_lookup",
        verified: true,
        readOnlyWitness: true
      }
    : {
        kind: "seal_task_write",
        verified: true,
        capabilityWitness: true,
        capabilitySources: new Set([syntax.wrapperIdentity(readWrapper.apiFile, readWrapper.name)]),
        capabilitySourceFile: SEAL_COMPOSABLE
      };
}
