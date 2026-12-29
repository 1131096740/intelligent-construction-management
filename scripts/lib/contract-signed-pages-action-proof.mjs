// Semantic page-action proofs for signed-contract lifecycle & settlement pages.
// Resolves read/write wrappers by export name from `context.wrapperIndex` (API-file-agnostic),
// verifying trigger binding, server capability gating/guarding, direct wrapper invocation,
// and trusted authenticated single-GET capability provenance in the live Nest route manifest.

const WEB = "apps/web-admin/src";
const WORK_COMPLETION_PAGE = `${WEB}/pages/contracts/ContractWorkCompletionSection.vue`;
const DUAL_ARCHIVE_REVIEW_PAGE = `${WEB}/pages/contracts/ContractSignedArchiveDualReviewSection.vue`;
const TAX_FACTS_PAGE = `${WEB}/pages/contracts/EffectiveContractTaxFacts.vue`;
const SIGNED_CHANGES_PAGE = `${WEB}/pages/contracts/SignedContractChanges.vue`;
const SIGNED_SETTLEMENT_PAGE = `${WEB}/pages/settlements/SignedContractSettlementPage.vue`;
const PAYMENT_BASIS_PAGE = `${WEB}/pages/payments/SignedSettlementPaymentBasisPanel.vue`;

const CONTRACT_ROUTE = "/合同管理/:contractId";
const SETTLEMENT_ROUTE = "/结算工作台/已签登记";
const PAYMENT_BASIS_ROUTE = "/付款工作台/新建";

const ACTIONS = {
  "contract-generated-archive.upload-file": {
    page: DUAL_ARCHIVE_REVIEW_PAGE,
    route: CONTRACT_ROUTE,
    usage: "background",
    element: "module",
    event: "call",
    handler: "uploadDualArchiveFileWithCapability",
    capability: "canSubmitArchive",
    readName: "fetchContractDetail",
    loaderName: "reload",
    wrapperNames: ["uploadPrivateFile"]
  },
  "contract-generated-archive.submit-for-director": {
    page: DUAL_ARCHIVE_REVIEW_PAGE,
    route: CONTRACT_ROUTE,
    element: "form",
    event: "submit",
    handler: "confirmSubmitForDirector",
    capability: "canSubmitArchive",
    readName: "fetchContractDetail",
    loaderName: "reload",
    wrapperNames: ["submitSignedContractArchiveV2"]
  },
  "contract-generated-archive.director-confirm": {
    page: DUAL_ARCHIVE_REVIEW_PAGE,
    route: CONTRACT_ROUTE,
    element: "form",
    event: "submit",
    handler: "submitDirectorConfirm",
    capability: "canDirectorConfirm",
    readName: "fetchContractDetail",
    loaderName: "reload",
    wrapperNames: ["confirmSignedContractArchiveV2Review"]
  },
  "contract-generated-archive.director-return": {
    page: DUAL_ARCHIVE_REVIEW_PAGE,
    route: CONTRACT_ROUTE,
    element: "form",
    event: "submit",
    handler: "submitDirectorReturn",
    capability: "canDirectorReturn",
    readName: "fetchContractDetail",
    loaderName: "reload",
    wrapperNames: ["returnSignedContractArchiveV2Review"]
  },
  "contract-generated-archive.withdraw": {
    page: DUAL_ARCHIVE_REVIEW_PAGE,
    route: CONTRACT_ROUTE,
    element: "approval-withdraw-dialog",
    event: "confirm",
    handler: "submitWithdrawArchive",
    capability: "canWithdrawArchive",
    readName: "fetchContractDetail",
    loaderName: "reload",
    wrapperNames: ["withdrawSignedContractArchiveV2Review"]
  },
  "contract-work-completion.save-draft": {
    page: WORK_COMPLETION_PAGE,
    route: CONTRACT_ROUTE,
    element: "form",
    event: "submit",
    handler: "save",
    capability: "canRegister",
    readName: "fetchWorkCompletions",
    loaderName: "reload",
    wrapperNames: ["saveWorkCompletionDraft"]
  },
  "contract-work-completion.revise-draft": {
    page: WORK_COMPLETION_PAGE,
    route: CONTRACT_ROUTE,
    element: "form",
    event: "submit",
    handler: "saveRevision",
    capability: "reviseTarget.canRevise",
    readName: "fetchWorkCompletions",
    loaderName: "reload",
    wrapperNames: ["reviseWorkCompletionDraft"]
  },
  "contract-work-completion.submit": {
    page: WORK_COMPLETION_PAGE,
    route: CONTRACT_ROUTE,
    element: "t-button",
    event: "click",
    handler: "submit",
    capability: "entry.canSubmit",
    readName: "fetchWorkCompletions",
    loaderName: "reload",
    wrapperNames: ["submitWorkCompletion"]
  },
  "contract-work-completion.withdraw": {
    page: WORK_COMPLETION_PAGE,
    route: CONTRACT_ROUTE,
    element: "form",
    event: "submit",
    handler: "confirmWithdraw",
    capability: "withdrawTarget.canWithdrawApproval",
    readName: "fetchWorkCompletions",
    loaderName: "reload",
    wrapperNames: ["withdrawWorkCompletion"]
  },
  "contract-work-completion.review": {
    page: WORK_COMPLETION_PAGE,
    route: CONTRACT_ROUTE,
    element: "form",
    event: "submit",
    handler: "review",
    capability: "reviewTarget.duty.canReview",
    readName: "fetchWorkCompletions",
    loaderName: "reload",
    wrapperNames: ["reviewWorkCompletion"]
  },
  "contract-tax-facts.submit": {
    page: TAX_FACTS_PAGE,
    route: CONTRACT_ROUTE,
    element: "t-form",
    event: "submit",
    handler: "submit",
    capability: "detail.canSubmit",
    readName: "fetchContractTaxRevisions",
    loaderName: "open",
    wrapperNames: ["submitContractTaxRevision"]
  },
  "contract-tax-facts.review": {
    page: TAX_FACTS_PAGE,
    route: CONTRACT_ROUTE,
    element: "t-button",
    event: "click",
    handler: "review",
    capability: "detail.canReview",
    readName: "fetchContractTaxRevisions",
    loaderName: "open",
    wrapperNames: ["reviewContractTaxRevision"]
  },
  "contract-signed-change.upload-file": {
    page: SIGNED_CHANGES_PAGE,
    route: CONTRACT_ROUTE,
    usage: "background",
    element: "module",
    event: "call",
    handler: "uploadSignedChangeFileWithCapability",
    capability: "detail.canSubmit",
    readName: "fetchSignedContractChanges",
    loaderName: "reload",
    wrapperNames: ["uploadPrivateFile"]
  },
  "contract-signed-change.submit": {
    page: SIGNED_CHANGES_PAGE,
    route: CONTRACT_ROUTE,
    element: "form",
    event: "submit",
    handler: "submit",
    capability: "detail.canSubmit",
    readName: "fetchSignedContractChanges",
    loaderName: "reload",
    wrapperNames: ["submitSignedContractChange"]
  },
  "contract-signed-change.review": {
    page: SIGNED_CHANGES_PAGE,
    route: CONTRACT_ROUTE,
    element: "form",
    event: "submit",
    handler: "review",
    capability: "detail.canReview",
    readName: "fetchSignedContractChanges",
    loaderName: "reload",
    wrapperNames: ["reviewSignedContractChange"]
  },
  "contract-signed-change.download-original": {
    page: SIGNED_CHANGES_PAGE,
    route: CONTRACT_ROUTE,
    element: "jg-inline-file-gallery",
    event: "download",
    handler: "downloadOriginal",
    capability: "detail.canDownloadOriginals",
    readName: "fetchSignedContractChanges",
    loaderName: "reload",
    wrapperNames: ["downloadPrivateFileByTicket"]
  },
  "signed-settlement.save": {
    page: SIGNED_SETTLEMENT_PAGE,
    route: SETTLEMENT_ROUTE,
    element: "t-button",
    event: "click",
    handler: "save",
    capability: "overview.canRegister",
    readName: "fetchSignedSettlementOverview",
    loaderName: "readOverview",
    wrapperNames: ["saveSignedSettlement", "submitSignedSettlement"]
  },
  "signed-settlement.review": {
    page: SIGNED_SETTLEMENT_PAGE,
    route: SETTLEMENT_ROUTE,
    element: "sensitive-action-dialog",
    event: "confirm",
    handler: "confirmReview",
    capability: "selected.canReview",
    readName: "fetchSignedSettlements",
    loaderName: "readProject",
    wrapperNames: ["reviewSignedSettlement"]
  },
  "signed-settlement.delete-draft": {
    page: SIGNED_SETTLEMENT_PAGE,
    route: SETTLEMENT_ROUTE,
    element: "t-popconfirm",
    event: "confirm",
    handler: "removeDraft",
    capability: "selected.canUpdate",
    readName: "fetchSignedSettlements",
    loaderName: "readProject",
    wrapperNames: ["deleteSignedSettlement"]
  },
  "signed-settlement.withdraw": {
    page: SIGNED_SETTLEMENT_PAGE,
    route: SETTLEMENT_ROUTE,
    element: "t-popconfirm",
    event: "confirm",
    handler: "withdrawPending",
    capability: "overview.canRegister",
    readName: "fetchSignedSettlementOverview",
    loaderName: "readOverview",
    wrapperNames: ["withdrawSignedSettlement"]
  },
  "signed-settlement.upload-file": {
    page: SIGNED_SETTLEMENT_PAGE,
    route: SETTLEMENT_ROUTE,
    element: "jg-file-uploader",
    event: "select-files",
    handler: "addFiles",
    capability: "overview.canRegister",
    readName: "fetchSignedSettlementOverview",
    loaderName: "readOverview",
    wrapperNames: ["uploadSignedSettlementFile"]
  },
  "signed-settlement.attachment-access": {
    page: SIGNED_SETTLEMENT_PAGE,
    route: SETTLEMENT_ROUTE,
    element: "jg-inline-file-gallery",
    event: "download",
    handler: "accessAttachment",
    capability: "selected.canReadAttachments",
    readName: "fetchSignedSettlements",
    loaderName: "readProject",
    wrapperNames: ["readSignedSettlementAttachment"]
  },
  "payment-basis.download-signed-attachment": {
    page: PAYMENT_BASIS_PAGE,
    route: PAYMENT_BASIS_ROUTE,
    element: "jg-inline-file-gallery",
    event: "download",
    handler: "openDownload",
    capability: "basis.canReadSignedAttachments",
    readName: "fetchSignedSettlementPaymentBasis",
    loaderName: "load",
    wrapperNames: ["readSignedSettlementAttachment", "downloadPrivateFileByTicket"]
  }
};

export const SIGNED_PAGE_ACTION_IDS = new Set(Object.keys(ACTIONS));

function localDefinition(context, name, syntax) {
  const bindings = syntax.topLevelScopeVariables(context.symbols.scopeManager, name);
  if (bindings.length !== 1) return null;
  return syntax.uniqueIndexedNode(context.symbols.definitionsByBinding, bindings[0]) ?? null;
}

function findReadWrapper(context, readName, syntax) {
  const matches = [];
  for (const wrapper of context.wrapperIndex.values()) {
    if (wrapper.name !== readName) continue;
    if (wrapper.returnProvenance !== "transparent_main_response") continue;
    const requests = syntax.normalizedMainRequests(wrapper);
    if (requests.length !== 1 || requests[0].method?.toUpperCase() !== "GET") continue;
    const route = context.nestRouteIndex.get(requests[0].normalizedKey);
    if (!route || route.authentication !== "authenticated" || route.isPublic !== false) continue;
    matches.push(wrapper);
  }
  return matches.length === 1 ? matches[0] : null;
}

function capabilityIdentifier(capabilitySource) {
  return capabilitySource.split(".").at(-1);
}

function nodeReferencesIdentifier(node, name, syntax) {
  let found = false;
  syntax.walkEstree(node, candidate => {
    if (found || !candidate) return;
    if (candidate.type === "Identifier" && candidate.name === name) found = true;
  });
  return found;
}

function hasCapabilityGateOrGuard(candidate, handler, capabilitySource, syntax) {
  const key = capabilityIdentifier(capabilitySource);
  let current = candidate?.elementNode ?? null;
  while (current?.type === "VElement") {
    const own = syntax.elementDirective(current, "if") ?? syntax.elementDirective(current, "else-if");
    if (own?.value?.expression && nodeReferencesIdentifier(own.value.expression, key, syntax)) {
      return true;
    }
    current = current.parent?.type === "VElement" ? current.parent : null;
  }
  let guarded = false;
  syntax.walkEstree(handler, node => {
    if (guarded || node.type !== "IfStatement") return;
    if (nodeReferencesIdentifier(node.test, key, syntax)) guarded = true;
  });
  return guarded;
}

export function proveSignedPageAction({ action, wrapper, context, syntax }) {
  const spec = ACTIONS[action.id];
  if (!spec || !context?.candidate) return null;
  const { candidate } = context;
  const expectedUsage = spec.usage ?? "page_action";
  const declaredNames = new Set(action.wrappers.map(entry => entry.name));
  if (
    action.sourceFile !== spec.page ||
    action.usage !== expectedUsage ||
    action.semantic !== "business_write" ||
    action.routePaths.length !== 1 ||
    action.routePaths[0] !== spec.route ||
    candidate.element !== spec.element ||
    candidate.event !== spec.event ||
    candidate.handler !== spec.handler ||
    action.trigger.element !== spec.element ||
    action.trigger.event !== spec.event ||
    action.trigger.handler !== spec.handler ||
    action.capability.kind !== "server_boolean" ||
    action.capability.source !== spec.capability ||
    action.wrappers.length !== spec.wrapperNames.length ||
    !spec.wrapperNames.every(name => declaredNames.has(name)) ||
    !spec.wrapperNames.includes(wrapper.name)
  ) {
    return null;
  }

  const handler = localDefinition(context, spec.handler, syntax);
  if (!handler || (handler.type !== "FunctionDeclaration" && handler.type !== "ArrowFunctionExpression")) {
    return null;
  }
  if (!hasCapabilityGateOrGuard(candidate, handler, spec.capability, syntax)) return null;
  if (syntax.importedWrapperCalls([handler], wrapper, context).length !== 1) return null;

  const readWrapper = findReadWrapper(context, spec.readName, syntax);
  if (!readWrapper) return null;
  const loader = localDefinition(context, spec.loaderName, syntax);
  if (!loader) return null;
  if (syntax.importedWrapperCalls([loader], readWrapper, context).length !== 1) return null;

  return {
    kind: "signed_page_action",
    verified: true,
    capabilityWitness: true,
    capabilitySources: new Set([syntax.wrapperIdentity(readWrapper.apiFile, readWrapper.name)]),
    capabilitySourceFile: spec.page
  };
}
