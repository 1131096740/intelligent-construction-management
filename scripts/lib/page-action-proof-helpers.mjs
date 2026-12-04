export function identity(syntax, wrapper) {
  return syntax.wrapperIdentity(wrapper.apiFile, wrapper.name);
}

export function localDefinition(context, name, syntax) {
  const bindings = syntax.topLevelScopeVariables(context.symbols.scopeManager, name);
  if (bindings.length !== 1) return null;
  return syntax.uniqueIndexedNode(context.symbols.definitionsByBinding, bindings[0]) ?? null;
}

export function containsPin(definition, source, syntax) {
  let found = false;
  syntax.walkEstree(definition, (node) => {
    if (found || !node) return;
    if (syntax.matches(node, source)) found = true;
  });
  return found;
}

function normalizedSource(source) {
  return typeof source === "string" ? source.replace(/\s+/g, " ").trim() : "";
}

export function sourceHasPin(source, pin) {
  return normalizedSource(source).includes(normalizedSource(pin));
}

export function readIsTrusted(context, read, syntax) {
  const wrapper = context.wrapperIndex.get(identity(syntax, read));
  if (!wrapper || wrapper.returnProvenance !== "transparent_main_response") return null;
  const requests = syntax.normalizedMainRequests(wrapper);
  if (requests.length !== 1 || requests[0].method?.toUpperCase() !== "GET") return null;
  const route = context.nestRouteIndex.get(requests[0].normalizedKey);
  if (!route || route.authentication !== "authenticated" || route.isPublic !== false) return null;
  return wrapper;
}

export function wrapperListMatches(action, expected, syntax) {
  if (!Array.isArray(action.wrappers) || action.wrappers.length !== expected.length) return false;
  const declared = new Set(action.wrappers.map(wrapper =>
    `${identity(syntax, wrapper)}\u0000${wrapper.variant ?? ""}`));
  return expected.every(wrapper =>
    declared.has(`${identity(syntax, wrapper)}\u0000`)) && action.wrappers.length === declared.size;
}

export function expressionMatches(node, expected, syntax) {
  const expression = node?.type === "VOnExpression"
    ? node.body?.length === 1 && node.body[0]?.type === "ExpressionStatement"
      ? node.body[0].expression
      : null
    : node;
  return Boolean(expression) && syntax.sameExpression(expression, expected);
}

export function dialogOpenerMatches({ action, context, spec, syntax }) {
  const ast = context.asts?.get(action.sourceFile);
  if (!ast) return false;
  let opener = null;
  syntax.walkEstree(ast, (node) => {
    if (opener || node?.type !== "VElement") return;
    const name = node.rawName ?? node.name;
    if (name !== "t-button") return;
    const clickDirective = syntax.elementDirective(node, "on", "click");
    if (!clickDirective?.value?.expression) return;
    if (expressionMatches(clickDirective.value.expression, spec.opener.handler, syntax)) opener = node;
  });
  if (!opener) return false;
  const ifDirective = syntax.elementDirective(opener, "if");
  if (!ifDirective?.value?.expression) return false;
  if (!expressionMatches(ifDirective.value.expression, spec.opener.gate, syntax)) return false;
  const openerHandler = localDefinition(context, spec.opener.handlerName, syntax);
  return Boolean(openerHandler) && containsPin(openerHandler, spec.opener.visiblePin, syntax);
}

export function capabilityPinsAreProven({ context, spec }) {
  for (const [file, pin] of spec.capabilityPins ?? []) {
    const source = context.sources?.get(file);
    if (!source || !sourceHasPin(source, pin)) return false;
  }
  return true;
}
