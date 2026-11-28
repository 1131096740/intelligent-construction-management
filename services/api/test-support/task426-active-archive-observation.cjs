'use strict';
// Never return child output, paths, signal text or exception messages.
function projectActiveArchiveObservation(result) {
  const output = typeof result?.stdout === 'string' ? result.stdout : '';
  return {
    outcome: result?.status === 0 ? 'EXIT_ZERO' : result?.error?.code === 'ETIMEDOUT' ? 'TIMEOUT' : result?.signal ? 'SIGNALED' : 'EXIT_NONZERO',
    acl: /(?:^|\n)TASK426_ACTIVE_ARCHIVE_ACL_RESTORED(?:\r?\n|$)/u.test(output) ? 'RESTORED' : 'UNPROVEN',
    projectionAcl: /(?:^|\n)TASK426_PROJECTION_ACL_RESTORED(?:\r?\n|$)/u.test(output) ? 'RESTORED' : 'UNPROVEN'
  };
}
function observeActiveArchiveCommand(previous, phase, command, result) {
  return phase === 'PUBLIC_LIFECYCLE' && command.includes('src/database/seal-retirement-329.native.test-support.ts')
    ? projectActiveArchiveObservation(result) : previous;
}
module.exports = { projectActiveArchiveObservation, observeActiveArchiveCommand };
