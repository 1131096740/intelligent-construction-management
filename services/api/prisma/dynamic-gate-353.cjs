'use strict';

const prior = require('./dynamic-gate-352.cjs');
const { count, terminal } = require('../../../.github/task12-install-295/contract-finance/payment-refund-353-profile.cjs');

// A lane is admitted only after its original business scope and 353 guards have
// a native entry. Missing mappings remain visible to the complete gate.
function commandFor353(groupId, candidateSha, shard) {
  if (groupId !== 'issue400_financial_correction_refund' || shard) return undefined;
  return ['.github/task12-install-295/contract-finance/run-contract-adjacent-ci.sh', candidateSha,
    'issue400_353', '--payment-refund-353'];
}
function unadmittedGroups353(groups) {
  return groups.filter(group => group.ciExecution !== 'manual-only' &&
    !commandFor353(group.id, undefined, group.pol113Pol115Shard)).map(group => group.id);
}
function matchesBaseline353(baseline) {
  return baseline?.expectedDirectoryCount === count && baseline.terminalMigration === terminal.name &&
    baseline.terminalMigrationChecksum === terminal.sha256;
}
function issue418Tests353() { return prior.issue418Tests352(); }
module.exports = { commandFor353, unadmittedGroups353, matchesBaseline353, issue418Tests353 };
