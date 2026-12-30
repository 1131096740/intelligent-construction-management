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
// A partial synthetic result is not an admission to an original complete group.
function commandFor354(groupId,sha,shard) {
  if(groupId==='pol113_pol115_business_entries') {
    if(shard!==undefined && shard!=='pol113_pol114' && shard!=='pol115_workbench') return undefined;
    return ['.github/task12-install-295/named-pol113-pol114/run-matrix346.sh',sha,shard??'all','--voucher-354'];
  }
  if(groupId==='remaining_dynamic_postgresql16') {
    const command=['.github/task12-install-295/contract-finance/run-remaining.sh',sha,'--voucher-354'];
    if(!shard) return command;
    if(shard==='core'||shard==='ledger') return [...command,`--shard=${shard}`];
    return undefined;
  }
  if(shard) return undefined;
  if(groupId==='issue400_funded_correction') return ['.github/task12-install-295/contract-finance/run-funded-353-ci.sh',sha,'--voucher-354'];
  if(groupId==='contract_finance_acceptance') return ['.github/task12-install-295/contract-finance/run.sh',sha,'--voucher-354','a187dc73a133114e1cfbbc891a4aec923abe2545'];
  if(groupId==='clearing_reconciliation_pol275') return ['.github/task12-install-295/contract-finance/run-contract-adjacent-ci.sh',sha,'pol275','--voucher-354','a187dc73a133114e1cfbbc891a4aec923abe2545'];
  const lanes={task398_shared_standard:'task398-standard',task398_browser:'browser-partial',task398_browser_completion:'browser-completion',employee_onboarding:'onboarding',general_procurement:'procurement',line_a_real_db:'line-a',historical_takeover_a28:'historical-takeover-a28',issue417_history_expense:'issue417',task410_company_proxy_repayment:'company-proxy',task407_public_cash_handover:'cash-handover',task409_principal_return:'principal-return',project_expense_execution:'expense-execution',project_expense_finance:'expense-finance',project_expense_receipt:'expense-receipt',contract_template_scenario:'template',contract_settlement_v2:'settlement',settlement_draft_lifecycle:'draft',project_financing_quota:'pfq',payment_execution:'payment-execution',fund_execution_v7:'v7',invoice_ledger_pol260:'invoice',
    necessary_expense_reserve_pol279:'pol279',project_fund_dispute_pol280:'pol280',
    operating_projection_pol108:'pol108-core',operating_projection_pol108_facts:'pol108-facts',operating_projection_pol108_impacts:'pol108-impacts',project_close_profit_pol109:'pol109'};
  if(Object.hasOwn(lanes,groupId)) return ['.github/task12-install-295/contract-finance/run-contract-adjacent-ci.sh',sha,lanes[groupId],'--voucher-354'];
  const issueGroups=new Set(['issue400_financial_correction_refund','issue403_actual_purchase_batch','issue404_reimbursement','issue405_other_project_payment','issue411_third_company_repayment',
    'issue413_construction_paid','issue414_construction_deduction','issue416_takeover_handover','issue416_his_gap','issue418_operating_dedup',
    'issue420_approval_center','issue421_signed_settlement_ledger','issue421b_four_ledger','issue422_archives']);
  if(issueGroups.has(groupId)) {
    const original=commandFor353(groupId,sha,shard);
    if(!original || original.at(-1)!=='--payment-refund-353') return undefined;
    return [...original.slice(0,-1),'--voucher-354'];
  }
  return undefined;
}
function unadmittedGroups354(groups) {
  return groups.filter(group=>group.ciExecution!=='manual-only'&&
    !commandFor354(group.id,undefined,group.pol113Pol115Shard)).map(group=>group.id);
}
function matchesBaseline354(baseline) {
  return baseline?.expectedDirectoryCount===354&&
    baseline.terminalMigration==='20261130010000_registered_payment_voucher_runtime_v2'&&
    baseline.terminalMigrationChecksum==='24615e2c2acffd6366455770bea7aef89d9ecbb505b7ef3d2fd00b78b95183e3';
}
function commandFor355(groupId,sha,shard) {
  return commandFor354(groupId,sha,shard);
}
function unadmittedGroups355(groups) {
  return unadmittedGroups354(groups);
}
function matchesBaseline355(baseline) {
  return baseline?.expectedDirectoryCount===355&&
    baseline.terminalMigration==='20261206000000_contract_rich_html_pdf_archive_v1'&&
    baseline.terminalMigrationChecksum==='f632e7fbb09a21e8a1255707a03a799c43aec87e7194f82a914f56fbbc9dbf0e';
}
function commandFor356(groupId,sha,shard) {
  if(!shard && groupId==='contract_simple_takeover') {
    return ['services/api/prisma/run-contract-simple-takeover-356.sh',sha];
  }
  return commandFor355(groupId,sha,shard);
}
function unadmittedGroups356(groups) {
  return groups.filter(group=>group.ciExecution!=='manual-only'&&
    !commandFor356(group.id,undefined,group.pol113Pol115Shard)).map(group=>group.id);
}
function matchesBaseline356(baseline) {
  return baseline?.expectedDirectoryCount===356&&
    baseline.terminalMigration==='20261206200000_contract_invoice_type_none'&&
    baseline.terminalMigrationChecksum==='a67db774d75218a7014b131e2bc3ab1c1e0d708c790a6ac57fd78e38e3bd4e77';
}
function commandFor358(groupId,sha,shard) {
  return commandFor356(groupId,sha,shard);
}
function unadmittedGroups358(groups) {
  return unadmittedGroups356(groups);
}
function matchesBaseline358(baseline) {
  return baseline?.expectedDirectoryCount===358&&
    baseline.terminalMigration==='20261207010000_pol_unsubmitted_draft_deletion'&&
    baseline.terminalMigrationChecksum==='7745b012afa2655610f5238f86f5754f80f680b4c9b96e208ef8b0e1d70eb622';
}
function commandFor359(groupId,sha,shard) {
  return commandFor358(groupId,sha,shard);
}
function unadmittedGroups359(groups) {
  return unadmittedGroups358(groups);
}
function matchesBaseline359(baseline) {
  return baseline?.expectedDirectoryCount===359&&
    baseline.terminalMigration==='20261207100000_fund_execution_default_parallel'&&
    baseline.terminalMigrationChecksum==='70fffa748e16893cc1252a86e47029b83b57ed72cbefc59cffc530c0e142aa4d';
}
function commandFor360(groupId,sha,shard) {
  return commandFor359(groupId,sha,shard);
}
function unadmittedGroups360(groups) {
  return unadmittedGroups359(groups);
}
function matchesBaseline360(baseline) {
  return baseline?.expectedDirectoryCount===360&&
    baseline.terminalMigration==='20261207120000_contract_version_payment_agreement_text'&&
    baseline.terminalMigrationChecksum==='d16813ffacbac3f21f258a4486ff825311965b7f96fa5b988f42e1690f04e942';
}
function commandFor361(groupId,sha,shard) {
  return commandFor360(groupId,sha,shard);
}
function unadmittedGroups361(groups) {
  return unadmittedGroups360(groups);
}
function matchesBaseline361(baseline) {
  return baseline?.expectedDirectoryCount===361&&
    baseline.terminalMigration==='20261207160000_comprehensive_staff_position'&&
    baseline.terminalMigrationChecksum==='abe032dcc601e55096c2c311a11e3aee41c46b8d59402faed07669bac7384cfe';
}
function commandFor362(groupId,sha,shard) {
  return commandFor361(groupId,sha,shard);
}
function unadmittedGroups362(groups) {
  return unadmittedGroups361(groups);
}
function matchesBaseline362(baseline) {
  return baseline?.expectedDirectoryCount===362&&
    baseline.terminalMigration==='20261208020000_core_query_indexes'&&
    baseline.terminalMigrationChecksum==='57e076abacc23c2b7d7af7c79ccd50ff13dcebfced91e2c218eb840efedb45aa';
}
function commandFor363(groupId,sha,shard) {
  return commandFor362(groupId,sha,shard);
}
function unadmittedGroups363(groups) {
  return unadmittedGroups362(groups);
}
function matchesBaseline363(baseline) {
  return baseline?.expectedDirectoryCount===363&&
    baseline.terminalMigration==='20261208113000_contract_v2_archive_review'&&
    baseline.terminalMigrationChecksum==='693f3f1de023accee99634a30b8ac174f3641d3a56f1ea999391fc6b04e31e65';
}
function commandFor364(groupId,sha,shard) {
  return commandFor363(groupId,sha,shard);
}
function unadmittedGroups364(groups) {
  return unadmittedGroups363(groups);
}
function matchesBaseline364(baseline) {
  return baseline?.expectedDirectoryCount===364&&
    baseline.terminalMigration==='20261208120000_signed_settlement_payment_basis_comprehensive_roles'&&
    baseline.terminalMigrationChecksum==='1773adf1c05388bffa9a46bf7718e705da72c92a02d440c33360f258285de1b1';
}
function commandFor365(groupId,sha,shard) {
  return commandFor364(groupId,sha,shard);
}
function unadmittedGroups365(groups) {
  return unadmittedGroups364(groups);
}
function matchesBaseline365(baseline) {
  return baseline?.expectedDirectoryCount===365&&
    baseline.terminalMigration==='20261208143000_same_company_basic_pool_operational_payment'&&
    baseline.terminalMigrationChecksum==='05330f839615a1f3c02efb93fed6a9bd0b1329a4535373986068f1437f5655af';
}
function commandFor366(groupId,sha,shard) {
  return commandFor365(groupId,sha,shard);
}
function unadmittedGroups366(groups) {
  return unadmittedGroups365(groups);
}
function matchesBaseline366(baseline) {
  return baseline?.expectedDirectoryCount===366&&
    baseline.terminalMigration==='20261208173000_restore_employee_loan_advance'&&
    baseline.terminalMigrationChecksum==='0da582223f1350f191fa9ed8b7018637cc1327ed043221909444320f011a73b6';
}
function commandFor367(groupId,sha,shard) {
  return commandFor366(groupId,sha,shard);
}
function unadmittedGroups367(groups) {
  return unadmittedGroups366(groups);
}
function matchesBaseline367(baseline) {
  return baseline?.expectedDirectoryCount===367&&
    baseline.terminalMigration==='20261208180000_public_cash_payment_subject_and_project_cost'&&
    baseline.terminalMigrationChecksum==='c573f1cd8d848574d6298ef795d63edbbe63118d3bf0bb63b2e37066df575d24';
}
function commandFor368(groupId,sha,shard) {
  return commandFor367(groupId,sha,shard);
}
function unadmittedGroups368(groups) {
  return unadmittedGroups367(groups);
}
function matchesBaseline368(baseline) {
  return baseline?.expectedDirectoryCount===368&&
    baseline.terminalMigration==='20261208190000_general_procurement_abandoned_status'&&
    baseline.terminalMigrationChecksum==='3fe2bb5fed326bf0e48388871e244209bbec10ffe6827b97a3d7a2924c06dc00';
}
function commandFor369(groupId,sha,shard) {
  return commandFor368(groupId,sha,shard);
}
function unadmittedGroups369(groups) {
  return unadmittedGroups368(groups);
}
function matchesBaseline369(baseline) {
  return baseline?.expectedDirectoryCount===369&&
    baseline.terminalMigration==='20261208200000_temporary_contract_advance'&&
    baseline.terminalMigrationChecksum==='1cf9eb3cd796c1d93a08b05a7720b9194127ef4403aaee8b8c8106f20dc62f15';
}
function commandFor370(groupId,sha,shard) {
  return commandFor369(groupId,sha,shard);
}
function unadmittedGroups370(groups) {
  return unadmittedGroups369(groups);
}
function matchesBaseline370(baseline) {
  return baseline?.expectedDirectoryCount===370&&
    baseline.terminalMigration==='20261208210000_project_cash_return_registration'&&
    baseline.terminalMigrationChecksum==='b5bdb8d5b71ee4cd8b85781cfa781fe7c4cb47c00e4ac539812ebb6e6b71137e';
}
function commandFor371(groupId,sha,shard) {
  return commandFor370(groupId,sha,shard);
}
function unadmittedGroups371(groups) {
  return unadmittedGroups370(groups);
}
function matchesBaseline371(baseline) {
  return baseline?.expectedDirectoryCount===371&&
    baseline.terminalMigration==='20261209100000_batch10_economic_review_acl_and_drop_wx_openid'&&
    baseline.terminalMigrationChecksum==='2db881fe9a39fc95ed6853596eb17a2a12ffda5d83f8225e29a0794dbab3bf2c';
}
function commandFor372(groupId,sha,shard) {
  return commandFor371(groupId,sha,shard);
}
function unadmittedGroups372(groups) {
  return unadmittedGroups371(groups);
}
function matchesBaseline372(baseline) {
  return baseline?.expectedDirectoryCount===372&&
    baseline.terminalMigration==='20261209120000_public_cash_company_daily_operational_payment'&&
    baseline.terminalMigrationChecksum==='377e8c3cd0533657c5cf9b06dcde819e4e8d4080d5d2828f91ceac39942077ce';
}
function commandFor373(groupId,sha,shard) {
  return commandFor372(groupId,sha,shard);
}
function unadmittedGroups373(groups) {
  return unadmittedGroups372(groups);
}
function matchesBaseline373(baseline) {
  return baseline?.expectedDirectoryCount===373&&
    baseline.terminalMigration==='20261209150000_finance_accountant_role_and_cashier_label'&&
    baseline.terminalMigrationChecksum==='f8bb40ea17b3cb2d1195cf19564dea30bb24823d4e3def534f225d7adef76528';
}
function commandFor374(groupId,sha,shard) {
  return commandFor373(groupId,sha,shard);
}
function unadmittedGroups374(groups) {
  return unadmittedGroups373(groups);
}
function matchesBaseline374(baseline) {
  return baseline?.expectedDirectoryCount===374&&
    baseline.terminalMigration==='20261209180000_batch1_party_categories_owner_contracts_director_record'&&
    baseline.terminalMigrationChecksum==='914f1ed2b969d2cf43b1fe2dd11a5611b05e977dbe04baed7a82d54fdc7374cc';
}
function commandFor375(groupId,sha,shard) {
  return commandFor374(groupId,sha,shard);
}
function unadmittedGroups375(groups) {
  return unadmittedGroups374(groups);
}
function matchesBaseline375(baseline) {
  return baseline?.expectedDirectoryCount===375&&
    baseline.terminalMigration==='20261209181000_batch2_external_contract_approval_applications'&&
    baseline.terminalMigrationChecksum==='0aa171c9d7704efdc8c77cdf339ead3d2d5a5658c9bb1c17df56dc179fd96ae1';
}
function commandFor376(groupId,sha,shard) {
  return commandFor375(groupId,sha,shard);
}
function unadmittedGroups376(groups) {
  return unadmittedGroups375(groups);
}
function matchesBaseline376(baseline) {
  return baseline?.expectedDirectoryCount===376&&
    baseline.terminalMigration==='20261209182000_batch3_offbook_affiliate_payment_requests'&&
    baseline.terminalMigrationChecksum==='698066bac3d1c9cc528d660befc2e23338c6b6d46ce614e0586c2133b49c661a';
}
function commandFor377(groupId,sha,shard) {
  return commandFor376(groupId,sha,shard);
}
function unadmittedGroups377(groups) {
  return unadmittedGroups376(groups);
}
function matchesBaseline377(baseline) {
  return baseline?.expectedDirectoryCount===377&&
    baseline.terminalMigration==='20261209190000_direct_procurement_payment_and_closure'&&
    baseline.terminalMigrationChecksum==='18e0b7359946981de34fe61f650a02b1875fc45baca99b877b61309749e60104';
}
function commandFor378(groupId,sha,shard) {
  return commandFor377(groupId,sha,shard);
}
function unadmittedGroups378(groups) {
  return unadmittedGroups377(groups);
}
function matchesBaseline378(baseline) {
  return baseline?.expectedDirectoryCount===378&&
    baseline.terminalMigration==='20261209210000_expense_direct_payment_and_beijing_date'&&
    baseline.terminalMigrationChecksum==='a5ecf5facd51fe6dace06ae2e7cb1f9fb0a8c6702ef4ae946ac795fb872cda77';
}
function commandFor379(groupId,sha,shard) {
  return commandFor378(groupId,sha,shard);
}
function unadmittedGroups379(groups) {
  return unadmittedGroups378(groups);
}
function matchesBaseline379(baseline) {
  return baseline?.expectedDirectoryCount===379&&
    baseline.terminalMigration==='20261209220000_offline_paid_backfill_records'&&
    baseline.terminalMigrationChecksum==='1dfd1ec637dd144ba8f15801d53c731f59b34498d742c699cd409e181bf3ff22';
}
function commandFor380(groupId,sha,shard) {
  return commandFor379(groupId,sha,shard);
}
function unadmittedGroups380(groups) {
  return unadmittedGroups379(groups);
}
function matchesBaseline380(baseline) {
  return baseline?.expectedDirectoryCount===380&&
    baseline.terminalMigration==='20261209230000_runtime_role_missing_function_and_archive_grants'&&
    baseline.terminalMigrationChecksum==='796cc68cfc27e1592e7f830d0d2745ebf3df7ac7bcac64ccfee1e49e5c36b4fd';
}
function commandFor381(groupId,sha,shard) {
  return commandFor380(groupId,sha,shard);
}
function unadmittedGroups381(groups) {
  return unadmittedGroups380(groups);
}
function matchesBaseline381(baseline) {
  return baseline?.expectedDirectoryCount===381&&
    baseline.terminalMigration==='20261210060000_actual_purchase_batch_concurrency_guards'&&
    baseline.terminalMigrationChecksum==='4896e85ac84829ecef364c8f287341374469a13d0d682e41dc8da315d14ffbb3';
}
function commandFor382(groupId,sha,shard) {
  return commandFor381(groupId,sha,shard);
}
function unadmittedGroups382(groups) {
  return unadmittedGroups381(groups);
}
function matchesBaseline382(baseline) {
  return baseline?.expectedDirectoryCount===382&&
    baseline.terminalMigration==='20261210070000_perf_core_indexes_and_trgm'&&
    baseline.terminalMigrationChecksum==='ff9925415456c550ab18ffa4171cb31333814694547245a0b31da6de431234f4';
}
function commandFor383(groupId,sha,shard) {
  return commandFor382(groupId,sha,shard);
}
function unadmittedGroups383(groups) {
  return unadmittedGroups382(groups);
}
function matchesBaseline383(baseline) {
  return baseline?.expectedDirectoryCount===383&&
    baseline.terminalMigration==='20261210080000_duty_notification_outbox_and_job_notify'&&
    baseline.terminalMigrationChecksum==='61dc23e44b2930f76f08eac6b22551d2411b0e4a855812a4b8a56b0ebb901e7d';
}
function commandFor384(groupId,sha,shard) {
  return commandFor383(groupId,sha,shard);
}
function unadmittedGroups384(groups) {
  return unadmittedGroups383(groups);
}
function matchesBaseline384(baseline) {
  return baseline?.expectedDirectoryCount===384&&
    baseline.terminalMigration==='20261210150000_legacy_procurement_v1_unlock'&&
    baseline.terminalMigrationChecksum==='4f91ce1d2c9ebaa1184885553d5306c077a444ac9369d7de38dd2ce924d875c1';
}
function commandFor385(groupId,sha,shard) {
  return commandFor384(groupId,sha,shard);
}
function unadmittedGroups385(groups) {
  return unadmittedGroups384(groups);
}
function matchesBaseline385(baseline) {
  return baseline?.expectedDirectoryCount===385&&
    baseline.terminalMigration==='20261210160000_historical_receipts_and_non_operating_income'&&
    baseline.terminalMigrationChecksum==='d0dd255c2d8b301457fba2640a8b7f85cb972c25446a4864a53bc1e76e98c4fa';
}
function commandFor386(groupId,sha,shard) {
  return commandFor385(groupId,sha,shard);
}
function unadmittedGroups386(groups) {
  return unadmittedGroups385(groups);
}
function matchesBaseline386(baseline) {
  return baseline?.expectedDirectoryCount===386&&
    baseline.terminalMigration==='20261210170000_operating_projection_watermark_and_storage_tuning'&&
    baseline.terminalMigrationChecksum==='fc214df8a299f414f2f823ccbe700ee1df1f71e7a73f8081eb26664b97ae307a';
}
function commandFor387(groupId,sha,shard) {
  return commandFor386(groupId,sha,shard);
}
function unadmittedGroups387(groups) {
  return unadmittedGroups386(groups);
}
function matchesBaseline387(baseline) {
  return baseline?.expectedDirectoryCount===387&&
    baseline.terminalMigration==='20261211010000_operational_payment_and_loan_opening_treatment'&&
    baseline.terminalMigrationChecksum==='eb725088c1b6bfc388ced76622dd997b547b9ef452d565bd405664d6171e29d2';
}
function commandFor388(groupId,sha,shard) {
  return commandFor387(groupId,sha,shard);
}
function unadmittedGroups388(groups) {
  return unadmittedGroups387(groups);
}
function matchesBaseline388(baseline) {
  return baseline?.expectedDirectoryCount===388&&
    baseline.terminalMigration==='20261211120000_expense_claim_merged_procurement_links'&&
    baseline.terminalMigrationChecksum==='a8e4766d0ad61975ba3143866eb241dfe14b8ea7d45f2d0faef00c667b06dde3';
}
function commandFor389(groupId,sha,shard) {
  return commandFor388(groupId,sha,shard);
}
function unadmittedGroups389(groups) {
  return unadmittedGroups388(groups);
}
function matchesBaseline389(baseline) {
  return baseline?.expectedDirectoryCount===389&&
    baseline.terminalMigration==='20261211130000_expense_claim_payment_batches'&&
    baseline.terminalMigrationChecksum==='186ec27373094ed61a12dba542693d2d50263fbe86fb911911c1b38bbfefb99e';
}
function commandFor390(groupId,sha,shard) {
  return commandFor389(groupId,sha,shard);
}
function unadmittedGroups390(groups) {
  return unadmittedGroups389(groups);
}
function matchesBaseline390(baseline) {
  return baseline?.expectedDirectoryCount===390&&
    baseline.terminalMigration==='20261211140000_simple_upward_historical_signed_settlement_source'&&
    baseline.terminalMigrationChecksum==='4611dce013f4781aaa8a99d3adfa8fb9a81528690c36117895686cb52f10fd7f';
}
function commandFor391(groupId,sha,shard) {
  return commandFor390(groupId,sha,shard);
}
function unadmittedGroups391(groups) {
  return unadmittedGroups390(groups);
}
function matchesBaseline391(baseline) {
  return baseline?.expectedDirectoryCount===391&&
    baseline.terminalMigration==='20261211150000_user_form_draft_box'&&
    baseline.terminalMigrationChecksum==='53b0b231dbb285df4f5383ef0fdfdc9690a19df823bcdc781bc82e257caa7485';
}
function commandFor392(groupId,sha,shard) {
  return commandFor391(groupId,sha,shard);
}
function unadmittedGroups392(groups) {
  return unadmittedGroups391(groups);
}
function matchesBaseline392(baseline) {
  return baseline?.expectedDirectoryCount===392&&
    baseline.terminalMigration==='20261213130000_sms_challenge_login_2fa_purpose'&&
    baseline.terminalMigrationChecksum==='c6c16271eddec5949fb319078d3d57ae6fdf5799aa484246f1e5be8b0709c617';
}
function commandFor393(groupId,sha,shard) {
  return commandFor392(groupId,sha,shard);
}
function unadmittedGroups393(groups) {
  return unadmittedGroups392(groups);
}
function matchesBaseline393(baseline) {
  return baseline?.expectedDirectoryCount===393&&
    baseline.terminalMigration==='20261213170000_pg_tamper_guards_and_immutable_logs'&&
    baseline.terminalMigrationChecksum==='c9c2320108b1d55e1af1543fa0c88fe73c6df2fe821ad4bd3e447f10314a22dd';
}
function commandFor394(groupId,sha,shard) {
  return commandFor393(groupId,sha,shard);
}
function unadmittedGroups394(groups) {
  return unadmittedGroups393(groups);
}
function matchesBaseline394(baseline) {
  return baseline?.expectedDirectoryCount===394&&
    baseline.terminalMigration==='20261214010000_s2_a_db_hardening_and_refresh_family'&&
    baseline.terminalMigrationChecksum==='63776d4245a8ddd100aeefe0804cca92e3c26ae542217adfb3b49a6dab79eb6a';
}
function commandFor395(groupId,sha,shard) {
  return commandFor394(groupId,sha,shard);
}
function unadmittedGroups395(groups) {
  return unadmittedGroups394(groups);
}
function matchesBaseline395(baseline) {
  return baseline?.expectedDirectoryCount===395&&
    baseline.terminalMigration==='20261214020000_upward_remittance_fund_account_linkage'&&
    baseline.terminalMigrationChecksum==='355c5ef3f4bf0a3816f449bad194f4763aefb814fc42e2a9af4d5a7e9f5a1a2e';
}
function commandFor396(groupId,sha,shard) {
  return commandFor395(groupId,sha,shard);
}
function unadmittedGroups396(groups) {
  return unadmittedGroups395(groups);
}
function matchesBaseline396(baseline) {
  return baseline?.expectedDirectoryCount===396&&
    baseline.terminalMigration==='20261214150000_principal_repayment_backfill_and_rolling_ledger'&&
    baseline.terminalMigrationChecksum==='011fcd57ffce499f41b346ae6c5b811f482de54f17b970add48da044622eaebd';
}
function commandFor397(groupId,sha,shard) {
  return commandFor396(groupId,sha,shard);
}
function unadmittedGroups397(groups) {
  return unadmittedGroups396(groups);
}
function matchesBaseline397(baseline) {
  return baseline?.expectedDirectoryCount===397&&
    baseline.terminalMigration==='20261214170000_company_transfer_v2_fund_linkage'&&
    baseline.terminalMigrationChecksum==='fb9cb7a5193f050558a74d0577cb37543d038085d8abec6d96f218b266d57f22';
}
function commandFor398(groupId,sha,shard) {
  return commandFor397(groupId,sha,shard);
}
function unadmittedGroups398(groups) {
  return unadmittedGroups397(groups);
}
function matchesBaseline398(baseline) {
  return baseline?.expectedDirectoryCount===398&&
    baseline.terminalMigration==='20261214180000_company_bank_fee_accounting'&&
    baseline.terminalMigrationChecksum==='b743be6446c3c0e2fc5d6cc84853d40f57b4dab8251fcb8a6f960b1437728591';
}
function commandFor399(groupId,sha,shard) {
  return commandFor398(groupId,sha,shard);
}
function unadmittedGroups399(groups) {
  return unadmittedGroups398(groups);
}
function matchesBaseline399(baseline) {
  return baseline?.expectedDirectoryCount===399&&
    baseline.terminalMigration==='20261215150000_outbound_loan_core_and_repayment'&&
    baseline.terminalMigrationChecksum==='0e3bae74caa70409179596646daf6ed0083b95017eb866a6c552ff32af364cc2';
}
function commandFor400(groupId,sha,shard) {
  return commandFor399(groupId,sha,shard);
}
function unadmittedGroups400(groups) {
  return unadmittedGroups399(groups);
}
function matchesBaseline400(baseline) {
  return baseline?.expectedDirectoryCount===400&&
    baseline.terminalMigration==='20261215180000_expense_claim_external_applicant_phone_optional'&&
    baseline.terminalMigrationChecksum==='3f411d08f78147863bd9f0722337be89610d36a30fa19603f9adfc1513071afb';
}
function commandFor401(groupId,sha,shard) {
  return commandFor400(groupId,sha,shard);
}
function unadmittedGroups401(groups) {
  return unadmittedGroups400(groups);
}
function matchesBaseline401(baseline) {
  return baseline?.expectedDirectoryCount===401&&
    baseline.terminalMigration==='20261215180000_outbound_loan_linkages_and_bilateral_offset'&&
    baseline.terminalMigrationChecksum==='e4bd6b4ed060f854dd3907f7e29821b1a69105609fc1742bb1cb0901333c0233';
}
function commandFor402(groupId,sha,shard) {
  return commandFor401(groupId,sha,shard);
}
function unadmittedGroups402(groups) {
  return unadmittedGroups401(groups);
}
function matchesBaseline402(baseline) {
  return baseline?.expectedDirectoryCount===402&&
    baseline.terminalMigration==='20261215190000_petty_cash_external_borrower'&&
    baseline.terminalMigrationChecksum==='e100588e7ebc8ba0d788afbf42de5f434b2d8540f0874b5d7edd4b96b0847df8';
}
function commandFor403(groupId,sha,shard) {
  return commandFor402(groupId,sha,shard);
}
function unadmittedGroups403(groups) {
  return unadmittedGroups402(groups);
}
function matchesBaseline403(baseline) {
  return baseline?.expectedDirectoryCount===403&&
    baseline.terminalMigration==='20261216163000_affiliate_contract_fact_pending_void'&&
    baseline.terminalMigrationChecksum==='fe59e5559c038d8c77f51064042e03c52e4413f648fc1609d5329ecf06467ce4';
}
function commandFor404(groupId,sha,shard) {
  return commandFor403(groupId,sha,shard);
}
function unadmittedGroups404(groups) {
  return unadmittedGroups403(groups);
}
function matchesBaseline404(baseline) {
  return baseline?.expectedDirectoryCount===404&&
    baseline.terminalMigration==='20261216180000_owner_settlement_payment_1step_and_history'&&
    baseline.terminalMigrationChecksum==='14ca6c1736beeaff25417616b38d9ce76b9bab1b5a142e09af3a547128021b09';
}
function commandFor405(groupId,sha,shard) {
  return commandFor404(groupId,sha,shard);
}
function unadmittedGroups405(groups) {
  return unadmittedGroups404(groups);
}
function matchesBaseline405(baseline) {
  return baseline?.expectedDirectoryCount===405&&
    baseline.terminalMigration==='20261216190000_payment_execution_correction_rejection'&&
    baseline.terminalMigrationChecksum==='3abf3ea0d2547635f80861e477c93c3f1efd4795ad74032cd042838c712bb9a4';
}
function commandFor406(groupId,sha,shard) {
  return commandFor405(groupId,sha,shard);
}
function unadmittedGroups406(groups) {
  return unadmittedGroups405(groups);
}
function matchesBaseline406(baseline) {
  return baseline?.expectedDirectoryCount===406&&
    baseline.terminalMigration==='20261216200000_self_operated_general_contractor'&&
    baseline.terminalMigrationChecksum==='65709f7ef97aed49b9499fa1ca93b4c2be10e89cb2f730f19400cdf729970873';
}
function commandFor407(groupId,sha,shard) {
  return commandFor406(groupId,sha,shard);
}
function unadmittedGroups407(groups) {
  return unadmittedGroups406(groups);
}
function matchesBaseline407(baseline) {
  return baseline?.expectedDirectoryCount===407&&
    baseline.terminalMigration==='20261218010000_phase1_ledger_balance_hardening'&&
    baseline.terminalMigrationChecksum==='6316df03249a55dd02c7cc60b6697cad4b470328aeb6f93e88a896dfb9a2dfa5';
}
function commandFor408(groupId,sha,shard) {
  return commandFor407(groupId,sha,shard);
}
function unadmittedGroups408(groups) {
  return unadmittedGroups407(groups);
}
function matchesBaseline408(baseline) {
  return baseline?.expectedDirectoryCount===408&&
    baseline.terminalMigration==='20261218020000_phase2_auto_pool_cross_project'&&
    baseline.terminalMigrationChecksum==='d7b5164f53c17cedc9236782f14b2ab58d681e6b1a50ba40fcc31b129e2a23bd';
}
function commandFor409(groupId,sha,shard) {
  return commandFor408(groupId,sha,shard);
}
function unadmittedGroups409(groups) {
  return unadmittedGroups408(groups);
}
function matchesBaseline409(baseline) {
  return baseline?.expectedDirectoryCount===409&&
    baseline.terminalMigration==='20261218030000_phase2_legacy_debt_offset_and_pool_receipt'&&
    baseline.terminalMigrationChecksum==='c47fcd685dbb52efcb83e62bc7af2962b2ad442ba10344574cb0a3cdee41890a';
}
function commandFor410(groupId,sha,shard) {
  return commandFor409(groupId,sha,shard);
}
function unadmittedGroups410(groups) {
  return unadmittedGroups409(groups);
}
function matchesBaseline410(baseline) {
  return baseline?.expectedDirectoryCount===410&&
    baseline.terminalMigration==='20261218040000_phase3_principal_return_and_expense_reversal'&&
    baseline.terminalMigrationChecksum==='a8a29981cfd4272e2212440b4f28ba445c2e16d30efb2e155e30f93d4fa161c1';
}
function commandFor411(groupId,sha,shard) {
  return commandFor410(groupId,sha,shard);
}
function unadmittedGroups411(groups) {
  return unadmittedGroups410(groups);
}
function matchesBaseline411(baseline) {
  return baseline?.expectedDirectoryCount===411&&
    baseline.terminalMigration==='20261218050000_allow_direct_and_affiliate_payment_remainder_withdrawal'&&
    baseline.terminalMigrationChecksum==='875da780b991c98c2c238c3a65e861ecf993b19c45eb4f8e052a47cb1cd6875e';
}
function commandFor412(groupId,sha,shard) {
  return commandFor411(groupId,sha,shard);
}
function unadmittedGroups412(groups) {
  return unadmittedGroups411(groups);
}
function matchesBaseline412(baseline) {
  return baseline?.expectedDirectoryCount===412&&
    baseline.terminalMigration==='20261218060000_project_fund_plan_core'&&
    baseline.terminalMigrationChecksum==='f76dad046113a1830d118f3e3182e49b87b39f49d69ec14b0eaa67ae3212b15a';
}
function commandFor413(groupId,sha,shard) {
  return commandFor412(groupId,sha,shard);
}
function unadmittedGroups413(groups) {
  return unadmittedGroups412(groups);
}
function matchesBaseline413(baseline) {
  return baseline?.expectedDirectoryCount===413&&
    baseline.terminalMigration==='20261221010000_project_fund_plan_system_affiliate_contracts'&&
    baseline.terminalMigrationChecksum==='07c7fac2cdd61741f77b976ae5b2891c5e07b46136165942b256231b7441e9ee';
}
function commandFor414(groupId,sha,shard) {
  return commandFor413(groupId,sha,shard);
}
function unadmittedGroups414(groups) {
  return unadmittedGroups413(groups);
}
function matchesBaseline414(baseline) {
  return baseline?.expectedDirectoryCount===414&&
    baseline.terminalMigration==='20261222010000_allow_backdating_construction_enterprise_effective_from'&&
    baseline.terminalMigrationChecksum==='b160afc1503abbb3b66497c5212fef1729276103d1cd92e599d6bdfcfe2ae4e6';
}
function commandFor415(groupId,sha,shard) {
  return commandFor414(groupId,sha,shard);
}
function unadmittedGroups415(groups) {
  return unadmittedGroups414(groups);
}
function matchesBaseline415(baseline) {
  return baseline?.expectedDirectoryCount===415&&
    baseline.terminalMigration==='20261222170000_other_contract_unification'&&
    baseline.terminalMigrationChecksum==='d836a9e57fc0d80d8277a1ae7aa77ee2cb1e09c7df5f769ed0e134d319102e02';
}
function commandFor416(groupId,sha,shard) {
  return commandFor415(groupId,sha,shard);
}
function unadmittedGroups416(groups) {
  return unadmittedGroups415(groups);
}
function matchesBaseline416(baseline) {
  return baseline?.expectedDirectoryCount===416&&
    baseline.terminalMigration==='20261223000000_contract_takeover_cashier_finance_split'&&
    baseline.terminalMigrationChecksum==='0c168d640001cb3d86d1bc02a066cd3c6e6054d48d12e5fb90d3b93de78387ef';
}
function commandFor417(groupId,sha,shard) {
  return commandFor416(groupId,sha,shard);
}
function unadmittedGroups417(groups) {
  return unadmittedGroups416(groups);
}
function matchesBaseline417(baseline) {
  return baseline?.expectedDirectoryCount===417&&
    baseline.terminalMigration==='20261223010000_serial_approval_triggers_alignment'&&
    baseline.terminalMigrationChecksum==='7da8b1591c5a80e73e918f8a39786e7cb8103ff98db29a99fe60ddbf3df1aca5';
}
function commandFor418(groupId,sha,shard) {
  return commandFor417(groupId,sha,shard);
}
function unadmittedGroups418(groups) {
  return unadmittedGroups417(groups);
}
function matchesBaseline418(baseline) {
  return baseline?.expectedDirectoryCount===418&&
    baseline.terminalMigration==='20261223020000_wave2_draft_edit_and_withdraw_alignment'&&
    baseline.terminalMigrationChecksum==='3c78fe38430f8c90985c3f2697eac09fde5841df91693b293996fc49465a7141';
}
function commandFor419(groupId,sha,shard) {
  return commandFor418(groupId,sha,shard);
}
function unadmittedGroups419(groups) {
  return unadmittedGroups418(groups);
}
function matchesBaseline419(baseline) {
  return baseline?.expectedDirectoryCount===419&&
    baseline.terminalMigration==='20261223030000_wave3_dual_track_and_independent_withdraw_draft'&&
    baseline.terminalMigrationChecksum==='0ebf653dd5bc3306cebad746bd278dd53e8bf35ce7870380843753f3d2016467';
}
function commandFor420(groupId,sha,shard) {
  return commandFor419(groupId,sha,shard);
}
function unadmittedGroups420(groups) {
  return unadmittedGroups419(groups);
}
function matchesBaseline420(baseline) {
  return baseline?.expectedDirectoryCount===420&&
    baseline.terminalMigration==='20261224010000_procurement_multi_reimburse_and_close_attachments'&&
    baseline.terminalMigrationChecksum==='a779dddbc3fa2f3c0dec8c052db7cb001c3f483e03a3430b1328c0c27cad4da3';
}
function commandFor421(groupId,sha,shard) {
  return commandFor420(groupId,sha,shard);
}
function unadmittedGroups421(groups) {
  return unadmittedGroups420(groups);
}
function matchesBaseline421(baseline) {
  return baseline?.expectedDirectoryCount===421&&
    baseline.terminalMigration==='20261224020000_wave2_invoice_receipt_and_signed_settlement_retention'&&
    baseline.terminalMigrationChecksum==='f9fe00fb0a949eeafcdb0ad645f4037d8a08ce61f6f35ac675d80e77e92792c3';
}
function commandFor422(groupId,sha,shard) {
  return commandFor421(groupId,sha,shard);
}
function unadmittedGroups422(groups) {
  return unadmittedGroups421(groups);
}
function matchesBaseline422(baseline) {
  return baseline?.expectedDirectoryCount===422&&
    baseline.terminalMigration==='20261225010000_auth_security_markers_and_sms_delivery_status'&&
    baseline.terminalMigrationChecksum==='edd9a54ce536f07a055433468cb1773ee5c03eb3cc0f2f30d3b6ff9b16bd8e7c';
}
function commandFor423(groupId,sha,shard) {
  return commandFor422(groupId,sha,shard);
}
function unadmittedGroups423(groups) {
  return unadmittedGroups422(groups);
}
function matchesBaseline423(baseline) {
  return baseline?.expectedDirectoryCount===423&&
    baseline.terminalMigration==='20261225020000_explicit_status_machines_for_auditlog_backed_models'&&
    baseline.terminalMigrationChecksum==='e18c65de27acef25bb11bb0ffd7e767b01ee7014ce746f12d2cfb927ab189ccd';
}
function commandFor424(groupId,sha,shard) {
  return commandFor423(groupId,sha,shard);
}
function unadmittedGroups424(groups) {
  return unadmittedGroups423(groups);
}
function matchesBaseline424(baseline) {
  return baseline?.expectedDirectoryCount===424&&
    baseline.terminalMigration==='20261225030000_project_owner_contract_trigger_and_takeover_guard'&&
    baseline.terminalMigrationChecksum==='3dd9e39265aa39245c83ada1f981b237b262892cb7fd48e4cdbef6b6dd96256f';
}
function commandFor425(groupId,sha,shard) {
  return commandFor424(groupId,sha,shard);
}
function unadmittedGroups425(groups) {
  return unadmittedGroups424(groups);
}
function matchesBaseline425(baseline) {
  return baseline?.expectedDirectoryCount===425&&
    baseline.terminalMigration==='20261229010000_cashier_transfer_batch_merge_void_and_priority'&&
    baseline.terminalMigrationChecksum==='2044f808f1ea317047e023063016215fdc6ab2cd682b5104df8f2e0838490f8c';
}
function commandFor426(groupId,sha,shard) {
  return commandFor425(groupId,sha,shard);
}
function unadmittedGroups426(groups) {
  return unadmittedGroups425(groups);
}
function matchesBaseline426(baseline) {
  return baseline?.expectedDirectoryCount===426&&
    baseline.terminalMigration==='20261229020000_contract_v2_archive_images_and_staff_scope'&&
    baseline.terminalMigrationChecksum==='f09048346d3efb0e836a0ff75aedd184c86dff6a89384b4839516a6420041387';
}
function commandFor427(groupId,sha,shard) {
  return commandFor426(groupId,sha,shard);
}
function unadmittedGroups427(groups) {
  return unadmittedGroups426(groups);
}
function matchesBaseline427(baseline) {
  return baseline?.expectedDirectoryCount===427&&
    baseline.terminalMigration==='20261230130000_audit_1b3_expense_reversal_debtor_and_spot_freeze'&&
    baseline.terminalMigrationChecksum==='54502a58bdc7fc2f8b9dab7afbc3b13e14edaf9458ce3f33cd81bfde40154ccd';
}
function commandFor428(groupId,sha,shard) {
  return commandFor427(groupId,sha,shard);
}
function unadmittedGroups428(groups) {
  return unadmittedGroups427(groups);
}
function matchesBaseline428(baseline) {
  return baseline?.expectedDirectoryCount===428&&
    baseline.terminalMigration==='20261230160000_audit_2d_spot_opening_paid_and_public_cash_refund_guards'&&
    baseline.terminalMigrationChecksum==='4b6a2e213008bd7a87a458bc41b2876951c7ee81ec30665d0c5dfcb9af25bd8e';
}
function commandFor429(groupId,sha,shard) {
  return commandFor428(groupId,sha,shard);
}
function unadmittedGroups429(groups) {
  return unadmittedGroups428(groups);
}
function matchesBaseline429(baseline) {
  return baseline?.expectedDirectoryCount===429&&
    baseline.terminalMigration==='20261230180000_work_completion_fact_serial_trigger_alignment'&&
    baseline.terminalMigrationChecksum==='ae2f135206ad70767783b9800c0a62c9845ecc896e4b8ba364f4fad28c886a19';
}
function commandFor430(groupId,sha,shard) {
  return commandFor429(groupId,sha,shard);
}
function unadmittedGroups430(groups) {
  return unadmittedGroups429(groups);
}
function matchesBaseline430(baseline) {
  return baseline?.expectedDirectoryCount===430&&
    baseline.terminalMigration==='20261230183000_audit_3c_third_party_repayment_triggers'&&
    baseline.terminalMigrationChecksum==='0287aef4a5e790a1412caa1086ff3b967bc716eb0a965295556a3e1ca4c15b2c';
}
module.exports={commandFor353,unadmittedGroups353,matchesBaseline353,issue418Tests353,
  commandFor354,unadmittedGroups354,matchesBaseline354,
  commandFor355,unadmittedGroups355,matchesBaseline355,
  commandFor356,unadmittedGroups356,matchesBaseline356,
  commandFor358,unadmittedGroups358,matchesBaseline358,
  commandFor359,unadmittedGroups359,matchesBaseline359,
  commandFor360,unadmittedGroups360,matchesBaseline360,
  commandFor361,unadmittedGroups361,matchesBaseline361,
  commandFor362,unadmittedGroups362,matchesBaseline362,
  commandFor363,unadmittedGroups363,matchesBaseline363,
  commandFor364,unadmittedGroups364,matchesBaseline364,
  commandFor365,unadmittedGroups365,matchesBaseline365,
  commandFor366,unadmittedGroups366,matchesBaseline366,
  commandFor367,unadmittedGroups367,matchesBaseline367,
  commandFor368,unadmittedGroups368,matchesBaseline368,
  commandFor369,unadmittedGroups369,matchesBaseline369,
  commandFor370,unadmittedGroups370,matchesBaseline370,
  commandFor371,unadmittedGroups371,matchesBaseline371,
  commandFor372,unadmittedGroups372,matchesBaseline372,
  commandFor373,unadmittedGroups373,matchesBaseline373,
  commandFor374,unadmittedGroups374,matchesBaseline374,
  commandFor375,unadmittedGroups375,matchesBaseline375,
  commandFor376,unadmittedGroups376,matchesBaseline376,
  commandFor377,unadmittedGroups377,matchesBaseline377,
  commandFor378,unadmittedGroups378,matchesBaseline378,
  commandFor379,unadmittedGroups379,matchesBaseline379,
  commandFor380,unadmittedGroups380,matchesBaseline380,
  commandFor381,unadmittedGroups381,matchesBaseline381,
  commandFor382,unadmittedGroups382,matchesBaseline382,
  commandFor383,unadmittedGroups383,matchesBaseline383,
  commandFor384,unadmittedGroups384,matchesBaseline384,
  commandFor385,unadmittedGroups385,matchesBaseline385,
  commandFor386,unadmittedGroups386,matchesBaseline386,
  commandFor387,unadmittedGroups387,matchesBaseline387,
  commandFor388,unadmittedGroups388,matchesBaseline388,
  commandFor389,unadmittedGroups389,matchesBaseline389,
  commandFor390,unadmittedGroups390,matchesBaseline390,
  commandFor391,unadmittedGroups391,matchesBaseline391,
  commandFor392,unadmittedGroups392,matchesBaseline392,
  commandFor393,unadmittedGroups393,matchesBaseline393,
  commandFor394,unadmittedGroups394,matchesBaseline394,
  commandFor395,unadmittedGroups395,matchesBaseline395,
  commandFor396,unadmittedGroups396,matchesBaseline396,
  commandFor397,unadmittedGroups397,matchesBaseline397,
  commandFor398,unadmittedGroups398,matchesBaseline398,
  commandFor399,unadmittedGroups399,matchesBaseline399,
  commandFor400,unadmittedGroups400,matchesBaseline400,
  commandFor401,unadmittedGroups401,matchesBaseline401,
  commandFor402,unadmittedGroups402,matchesBaseline402,
  commandFor403,unadmittedGroups403,matchesBaseline403,
  commandFor404,unadmittedGroups404,matchesBaseline404,
  commandFor405,unadmittedGroups405,matchesBaseline405,
  commandFor406,unadmittedGroups406,matchesBaseline406,
  commandFor407,unadmittedGroups407,matchesBaseline407,
  commandFor408,unadmittedGroups408,matchesBaseline408,
  commandFor409,unadmittedGroups409,matchesBaseline409,
  commandFor410,unadmittedGroups410,matchesBaseline410,
  commandFor411,unadmittedGroups411,matchesBaseline411,
  commandFor412,unadmittedGroups412,matchesBaseline412,
  commandFor413,unadmittedGroups413,matchesBaseline413,
  commandFor414,unadmittedGroups414,matchesBaseline414,
  commandFor415,unadmittedGroups415,matchesBaseline415,
  commandFor416,unadmittedGroups416,matchesBaseline416,
  commandFor417,unadmittedGroups417,matchesBaseline417,
  commandFor418,unadmittedGroups418,matchesBaseline418,
  commandFor419,unadmittedGroups419,matchesBaseline419,
  commandFor420,unadmittedGroups420,matchesBaseline420,
  commandFor421,unadmittedGroups421,matchesBaseline421,
  commandFor422,unadmittedGroups422,matchesBaseline422,
  commandFor423,unadmittedGroups423,matchesBaseline423,
  commandFor424,unadmittedGroups424,matchesBaseline424,
  commandFor425,unadmittedGroups425,matchesBaseline425,
  commandFor426,unadmittedGroups426,matchesBaseline426,
  commandFor427,unadmittedGroups427,matchesBaseline427,
  commandFor428,unadmittedGroups428,matchesBaseline428,
  commandFor429,unadmittedGroups429,matchesBaseline429,
  commandFor430,unadmittedGroups430,matchesBaseline430};
