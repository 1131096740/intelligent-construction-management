'use strict';
const previous=require('./dynamic-gate-352.cjs');
const {count,terminal}=require('../../../.github/task12-install-295/contract-finance/payment-refund-353-profile.cjs');
// Only entries whose native 353 callbacks preserve the original 352 lane are admitted.
const admitted=new Set([
  'project_financing_quota','fund_execution_v7','invoice_ledger_pol260',
  'clearing_reconciliation_pol275','necessary_expense_reserve_pol279','project_fund_dispute_pol280',
  'operating_projection_pol108','operating_projection_pol108_facts','operating_projection_pol108_impacts',
  'project_close_profit_pol109','task407_public_cash_handover','task409_principal_return',
  'task410_company_proxy_repayment','issue400_financial_correction_refund'
]);
function commandFor353(groupId,sha,shard) {
  if(!admitted.has(groupId)||shard) return undefined;
  const command=previous.commandFor352(groupId,sha,shard);
  if(!command) return undefined;
  return command.map(value=>value==='--company-history-352'?'--payment-refund-353':
    value==='issue400_352'?'issue400_353':value);
}
function unadmittedGroups353(groups) {
  return groups.filter(group=>group.ciExecution!=='manual-only'&&
    !commandFor353(group.id,undefined,group.pol113Pol115Shard)).map(group=>group.id);
}
function matchesBaseline353(baseline) {
  return baseline?.expectedDirectoryCount===count&&baseline.terminalMigration===terminal.name&&
    baseline.terminalMigrationChecksum===terminal.sha256;
}
module.exports={commandFor353,unadmittedGroups353,matchesBaseline353,issue418Tests353:previous.issue418Tests352};
