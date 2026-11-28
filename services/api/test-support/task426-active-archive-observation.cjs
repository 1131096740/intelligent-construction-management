'use strict';
// Never return child output, paths, signal text or exception messages.
function projectActiveArchiveObservation(result) {
  const output = typeof result?.stdout === 'string' ? result.stdout : '';
  return {
    outcome: result?.status === 0 ? 'EXIT_ZERO' : result?.error?.code === 'ETIMEDOUT' ? 'TIMEOUT' : result?.signal ? 'SIGNALED' : 'EXIT_NONZERO',
    acl: /(?:^|\n)TASK426_ACTIVE_ARCHIVE_ACL_RESTORED(?:\r?\n|$)/u.test(output) ? 'RESTORED' : 'UNPROVEN'
  };
}
module.exports = { projectActiveArchiveObservation };
