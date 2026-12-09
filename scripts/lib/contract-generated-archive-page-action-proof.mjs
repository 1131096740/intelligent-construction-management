// Semantic page-action proof for V2 generated signed-contract archive
// (`ContractSignedArchiveSection.vue` + `use-contract-signed-archive.ts`).
// Behavioral invariants (idempotency locks, digest checks, error recovery)
// are covered by executable Vitest tests in `use-contract-signed-archive.test.ts`.

import {
  findUniqueWrapper,
  namedDefinition,
  proveContractSigningParent,
  SEAL_COMPOSABLE,
  SEAL_PAGE,
  sectionInvokesComposableMethod,
  trustedSingleRouteWrapper
} from "./contract-seal-page-action-proof.mjs";

export const GENERATED_ARCHIVE_CONSUMER = SEAL_COMPOSABLE;
export const GENERATED_ARCHIVE_WRITE = "archiveSignedContractV2";
export const GENERATED_ARCHIVE_UPLOAD = "uploadPrivateFile";
export const GENERATED_ARCHIVE_CONFIRM = "contract-generated-archive.confirm";
export const GENERATED_ARCHIVE_RESUME = "contract-generated-archive.resume-original";
export const GENERATED_ARCHIVE_ACTIONS = new Set([GENERATED_ARCHIVE_CONFIRM, GENERATED_ARCHIVE_RESUME]);

const capabilityRead = "fetchContractDetail";
const resultLookup = "fetchSignedContractArchiveV2Result";
const specs = {
  [GENERATED_ARCHIVE_CONFIRM]: {
    handler: "submitArchive",
    method: "confirmArchive",
    wrappers: [GENERATED_ARCHIVE_UPLOAD, GENERATED_ARCHIVE_WRITE]
  },
  [GENERATED_ARCHIVE_RESUME]: {
    handler: "submitContinue",
    method: "continueArchive",
    wrappers: [GENERATED_ARCHIVE_WRITE]
  }
};

export function proveGeneratedArchivePageAction({ action, wrapper, context, syntax }) {
  const spec = specs[action.id];
  if (!spec || !context?.candidate) return null;
  const declaredNames = new Set(action.wrappers.map(entry => entry.name));
  if (
    action.sourceFile !== SEAL_PAGE ||
    action.usage !== "page_action" ||
    action.semantic !== "business_write" ||
    action.routePaths.length !== 1 ||
    action.routePaths[0] !== "/合同管理/:contractId" ||
    action.trigger.element !== "t-dialog" ||
    action.trigger.event !== "confirm" ||
    action.trigger.handler !== spec.handler ||
    context.candidate.element !== "t-dialog" ||
    context.candidate.event !== "confirm" ||
    context.candidate.handler !== spec.handler ||
    action.capability.kind !== "server_boolean" ||
    action.capability.source !== "v2Lifecycle.archiveAction.eligible" ||
    action.wrappers.length !== spec.wrappers.length ||
    !spec.wrappers.every(name => declaredNames.has(name)) ||
    !spec.wrappers.includes(wrapper.name)
  ) {
    return null;
  }

  const readWrapper = findUniqueWrapper(context.wrapperIndex, capabilityRead, syntax, "GET /contracts/:param");
  const lookupWrapper = findUniqueWrapper(context.wrapperIndex, resultLookup, syntax, "GET /contracts/:param/archive-requests/:param");
  const writeWrapper = findUniqueWrapper(context.wrapperIndex, GENERATED_ARCHIVE_WRITE, syntax, "POST /contracts/:param/signed-archive");
  const uploadWrapper = findUniqueWrapper(context.wrapperIndex, GENERATED_ARCHIVE_UPLOAD, syntax, "POST /files");
  if (
    !trustedSingleRouteWrapper(readWrapper, "GET /contracts/:param", context.nestRouteIndex, syntax, { transparent: true }) ||
    !trustedSingleRouteWrapper(lookupWrapper, "GET /contracts/:param/archive-requests/:param", context.nestRouteIndex, syntax, { transparent: true }) ||
    !trustedSingleRouteWrapper(writeWrapper, "POST /contracts/:param/signed-archive", context.nestRouteIndex, syntax) ||
    (spec.wrappers.includes(GENERATED_ARCHIVE_UPLOAD) && !trustedSingleRouteWrapper(uploadWrapper, "POST /files", context.nestRouteIndex, syntax))
  ) {
    return null;
  }

  if (!sectionInvokesComposableMethod(context.symbols, spec.handler, spec.method, syntax)) return null;

  const composableAst = context.asts.get(GENERATED_ARCHIVE_CONSUMER);
  if (!composableAst) return null;
  const composableSymbols = syntax.buildSymbolContext(composableAst, GENERATED_ARCHIVE_CONSUMER, context.sourceFileSet);
  const factory = namedDefinition(composableSymbols, "useContractSignedArchive", syntax);
  const method = factory && syntax.localCallable(factory.definition, spec.method, composableSymbols, true);
  if (!factory || !method) return null;

  const composableContext = { ...context, symbols: composableSymbols };
  if (
    syntax.importedWrapperCalls([factory.definition], readWrapper, composableContext).length === 0 ||
    syntax.importedWrapperCalls([factory.definition], lookupWrapper, composableContext).length === 0 ||
    syntax.importedWrapperCalls([factory.definition], writeWrapper, composableContext).length === 0 ||
    (spec.wrappers.includes(GENERATED_ARCHIVE_UPLOAD) &&
      syntax.importedWrapperCalls([factory.definition], uploadWrapper, composableContext).length === 0)
  ) {
    return null;
  }

  if (!proveContractSigningParent(context, syntax)) return null;

  return {
    kind: "contract_generated_archive_v2",
    verified: true,
    capabilityWitness: true,
    capabilitySources: new Set([syntax.wrapperIdentity(readWrapper.apiFile, readWrapper.name)]),
    capabilitySourceFile: GENERATED_ARCHIVE_CONSUMER
  };
}
