'use strict';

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

function classifySuiteFailure(report, child) {
  if (child.error?.code === 'ETIMEDOUT') return { kind: 'JEST_TIMEOUT' };
  if (child.signal) return { kind: 'JEST_TERMINATED' };
  const messages = Array.isArray(report?.testResults) ? report.testResults.map(row => typeof row?.message === 'string' ? row.message : '').join('\n') : '';
  if (/\bTS\d{4}\b|typescript|failed to compile/iu.test(messages)) return { kind: 'JEST_COMPILE' };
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
    receipt.consumerFailure = { kind: 'CONSUMER_SETUP_OR_PROCESS_FAILURE', ...(code && { code }) };
  } finally {
    try { await cleanup(); }
    catch { receipt.consumerCleanupFailure = { kind: 'CONSUMER_CLEANUP_FAILURE' }; }
  }
}
module.exports = { readJestReport, classifySuiteFailure, runPostBusinessChecks, runGuardedConsumer };
