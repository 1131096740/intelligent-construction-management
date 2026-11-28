'use strict';
const previous=require('./dynamic-gate-352.cjs');
const {count,terminal}=require('../../../.github/task12-install-295/contract-finance/payment-refund-353-profile.cjs');
// Only entries whose native 353 callbacks preserve the original 352 lane are admitted.
const admitted=new Set([
  'remaining_dynamic_postgresql16','contract_finance_acceptance',
  'project_expense_execution','project_expense_finance','project_expense_receipt',
  'project_financing_quota','contract_template_scenario','contract_settlement_v2','settlement_draft_lifecycle','fund_execution_v7','invoice_ledger_pol260','pol113_pol115_business_entries',
  'clearing_reconciliation_pol275','necessary_expense_reserve_pol279','project_fund_dispute_pol280',
  'operating_projection_pol108','operating_projection_pol108_facts','operating_projection_pol108_impacts',
  'project_close_profit_pol109','task407_public_cash_handover','task409_principal_return',
  'task410_company_proxy_repayment','line_a_real_db','task398_shared_standard','task398_browser','task398_browser_completion','historical_takeover_a28','payment_execution','employee_onboarding','general_procurement','issue400_financial_correction_refund',
  'issue403_actual_purchase_batch','issue404_reimbursement','issue405_other_project_payment',
  'issue411_third_company_repayment','issue413_construction_paid','issue414_construction_deduction',
  'issue416_his_gap','issue416_takeover_handover','issue417_history_expense','issue418_operating_dedup',
  'issue420_approval_center','issue421_signed_settlement_ledger','issue421b_four_ledger','issue422_archives'
]);
function commandFor353(groupId,sha,shard) {
  if(shard && groupId!=='pol113_pol115_business_entries') return undefined;
  if(groupId==='issue400_funded_correction') return ['.github/task12-install-295/contract-finance/run-funded-353-ci.sh',sha];
  if(!admitted.has(groupId)) return undefined;
  const command=previous.commandFor352(groupId,sha,shard);
  if(!command) return undefined;
  return command.map(value=>value==='--company-history-352'?'--payment-refund-353':
    typeof value==='string'&&/_352$/u.test(value)?value.replace(/_352$/u,'_353'):value);
}
function unadmittedGroups353(groups) {
  return groups.filter(group=>group.ciExecution!=='manual-only'&&
    !commandFor353(group.id,undefined,group.pol113Pol115Shard)).map(group=>group.id);
}
function matchesBaseline353(baseline) {
  return baseline?.expectedDirectoryCount===count&&baseline.terminalMigration===terminal.name&&
    baseline.terminalMigrationChecksum===terminal.sha256;
}
function issue418Tests353() {
  const gate346=require('./dynamic-gate-346.cjs');
  const {issueOrderedScopes353}=require('../../../.github/task12-install-295/contract-finance/issue-ordered/profiles.cjs');
  return gate346.issue418Tests346(issueOrderedScopes353.filter(scope=>scope.startsWith('issue418_')));
}
module.exports={commandFor353,unadmittedGroups353,matchesBaseline353,issue418Tests353};
