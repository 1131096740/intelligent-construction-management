'use strict';

const { stripVTControlCharacters } = require('node:util');

function readJestReport(file, fs) {
  try {
    if (!fs.existsSync(file)) return { report: null, error: 'REPORT_MISSING' };
    if (fs.statSync(file).size > 8 * 1024 * 1024) return { report: null, error: 'REPORT_TOO_LARGE' };
    let report;
    try { report = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch { return { report: null, error: 'REPORT_INVALID' }; }
    if (!report || typeof report !== 'object' || Array.isArray(report) || !Array.isArray(report.testResults) ||
        report.testResults.some(result => !result || !Array.isArray(result.assertionResults))) {
      return { report: null, error: 'REPORT_INVALID' };
    }
    return { report, error: null };
  } catch {
    return { report: null, error: 'REPORT_UNREADABLE' };
  }
}

const permissionObjects = new Set([
  'User', 'UserPosition', 'Position', 'ProjectMember', 'ProjectRosterMember', 'Project',
  'OperatingFact', 'OperatingImpactEntry', 'OperatingCostAttributionConfirmation', 'ExpensePublicCashCostLink',
  'RegisteredOperationalPayment', 'ExpenseClaimPaymentExecution', 'PaymentExecutionRefund', 'PaymentExecution',
  'PaymentRequest', 'RegisteredFundAccount', 'CompanyEntityVersion', 'CompanyEntity', 'ProjectAffiliateAssignment',
  'ProjectParticipatingCompany', 'ClearingCase', 'AuditLog', 'PaymentExecutionCorrection', 'RegisteredPaymentVoucher',
  'ProjectFundDisputeEntry', 'ProjectFundDisputeReplacement', 'ProjectNecessaryExpenseReserveEntry',
  'ProjectNecessaryExpenseReserveReplacement', 'HistoricalFinancialTakeoverRowMapping',
  'CompanyTransfer', 'CompanyTransferEvent', 'InterEntityRelationshipEntry', 'CompanyTransferOriginalDebtCorrection',
  'jg_company_transfer_correction_delta',
  'jg_read_payment_refund_capacity_v1', 'jg_read_payment_projection_corrections_v1',
  'jg_find_payment_projection_correction_executions_v1'
]);
function classifyPermissionText(text) {
  const match = /permission denied for (?:table|relation|function) ["']?([A-Za-z][A-Za-z0-9_]*)(?:["'\s:(]|$)/u.exec(text);
  return match ? (permissionObjects.has(match[1]) ? match[1] : 'OTHER') : undefined;
}
function classifyPermissionLog(before, after) {
  if (typeof before !== 'string' || typeof after !== 'string' || !after.startsWith(before)) return 'UNAVAILABLE';
  return classifyPermissionText(after.slice(before.length));
}

function classifyRaceDiagnostic(text) {
  const match = /\bJG400_RACE_(RC|SER)_(REFUND|CORRECTION)_(P2034|P2010|P2003|P2004|P2028|OTHER)_(23514|40001|40P01|OTHER)\b/u.exec(text);
  return match ? { isolation: match[1], first: match[2], prismaCode: match[3], sqlstate: match[4] } : undefined;
}

function classifySuiteFailure(report, child, testFile) {
  if (child.error?.code === 'ETIMEDOUT') return { kind: 'JEST_TIMEOUT' };
  if (child.signal) return { kind: 'JEST_TERMINATED' };
  const messages = Array.isArray(report?.testResults) ? report.testResults.map(row => typeof row?.message === 'string' ? row.message : '').join('\n') : '';
  if (/\bTS\d{4}\b|typescript|failed to compile/iu.test(messages)) {
    const clean = stripVTControlCharacters(messages);
    const code = clean.match(/\bTS\d{4}\b/u)?.[0];
    let line;
    if (typeof testFile === 'string' && /^src\/[a-zA-Z0-9_./-]+\.spec\.ts$/u.test(testFile)) {
      const escaped = testFile.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
      const match = clean.match(new RegExp(`(?:^|[\\s/])${escaped}:(\\d{1,6}):(\\d{1,6})\\s*-\\s*error\\s+(TS\\d{4})\\b`, 'mu'));
      if (match && match[3] === code && Number(match[1]) > 0) line = Number(match[1]);
    }
    return { kind: 'JEST_COMPILE', ...(code && { code }), ...(line && { line }) };
  }
  if (/Cannot find module|MODULE_NOT_FOUND/u.test(messages)) return { kind: 'MODULE_NOT_FOUND' };
  if (/PrismaClientInitializationError/u.test(messages)) return { kind: 'PRISMA_INITIALIZATION' };
  if (report?.testResults?.some(row => row.status === 'failed')) return { kind: 'JEST_SUITE_FAILURE' };
  if (child.error) return { kind: 'JEST_PROCESS_ERROR' };
  if (child.status !== 0) return { kind: 'JEST_PROCESS_FAILURE' };
  return { kind: 'JEST_REPORT_INCOMPLETE' };
}

// Defer failure until the installer has completed its own post-consumer and
// cleanup checks. Store fixed labels only, never private exception text.
async function runPostBusinessChecks(receipt, checks, captureFailure) {
  captureFailure();
  receipt.postBusinessChecks = [];
  for (const [label, check] of checks) {
    try {
      await check();
      receipt.postBusinessChecks.push({ label, status: 'passed' });
    } catch {
      receipt.postBusinessChecks.push({ label, status: 'failed' });
    }
  }
}
async function runGuardedConsumer(receipt, business, cleanup) {
  try {
    await business();
  } catch (error) {
    const code = error instanceof Error && /^[A-Z0-9_]{1,100}$/u.test(error.message) ? error.message : undefined;
    const observation = error && typeof error === 'object' ? error.psqlObservation : null;
    const sqlstate = typeof observation?.sqlstate === 'string' && /^[0-9A-Z]{5}$/u.test(observation.sqlstate) ? observation.sqlstate : undefined;
    const allowedMarkers = ['PAYMENT_RUNTIME_READ_REQUIRED', 'PAYMENT_RUNTIME_ROLE_INVALID', 'PAYMENT_RUNTIME_FUNCTION_MISSING',
      'PAYMENT_RUNTIME_PUBLIC_FUNCTION', 'PAYMENT_RUNTIME_GRANT_NOT_RESTRICTED'];
    const marker = allowedMarkers.includes(observation?.marker) ? observation.marker : undefined;
    receipt.consumerFailure = { kind: 'CONSUMER_SETUP_OR_PROCESS_FAILURE', ...(code && { code }),
      ...(sqlstate && { sqlstate }), ...(marker && { marker }), ...(observation?.permissionDenied === true && { permissionDenied: true }) };
  } finally {
    try { await cleanup(); }
    catch { receipt.consumerCleanupFailure = { kind: 'CONSUMER_CLEANUP_FAILURE' }; }
  }
}
module.exports = { readJestReport, classifySuiteFailure, classifyRaceDiagnostic, classifyPermissionText, classifyPermissionLog, runPostBusinessChecks, runGuardedConsumer };
