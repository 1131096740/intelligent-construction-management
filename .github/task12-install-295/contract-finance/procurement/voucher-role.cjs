'use strict';

function bindVoucherRole(context,receipt,role,ownerSql) {
  const kind={'general_procurement_runtime':'procurement','project_business_scope_runtime':'project-procurement'}[role];
  const ownerOid=receipt.databaseIdentity?.ownerOid;
  if(!kind||!/^[1-9][0-9]*$/u.test(ownerOid)||ownerOid==='10'||ownerOid!==receipt.databaseIdentity.actorOid)
    throw Error('PROCUREMENT_354_ROLE_IDENTITY');
  function replaceOnce(text,before,after) {
    if(text.split(before).length!==2)throw Error('PROCUREMENT_354_ROLE_MATERIAL');
    return text.replace(before,after);
  }
  async function setup(statement,password) {
    const create=`CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD '${password}';`;
    const pieces=statement.split(create);
    if(pieces.length!==2)throw Error('PROCUREMENT_354_ROLE_MATERIAL');
    let pre=replaceOnce(pieces[0],'current_user::regrole::oid<>10','current_user::regrole::oid<>'+ownerOid);
    pre=replaceOnce(pre,'datdba=10','datdba='+ownerOid);
    await ownerSql('ROLE_SETUP',pre+'COMMIT;');
    const clearingTables = ['Coverage','DecisionSeal','DefinitionReversal','Item','Resolution','ResolutionLine','Revision']
      .map(name=>"'ClearingReconciliation"+name+"'").join(',');
    let grants=pieces[1].replaceAll('p.proowner=10','p.proowner='+ownerOid);
    const marker=context.database.slice('jg_task01_'.length);
    grants=replaceOnce(grants,`ALTER DATABASE ${context.database} SET jg.procurement_run_id='${marker}';`, '');
    // The archived list predates separation of the clearing owner.
    if(grants.split("WHERE schemaname='public'\n    AND tablename IN (").length!==3)
      throw Error('PROCUREMENT_354_TABLE_GRANT_SCOPE');
    grants=grants.replaceAll("WHERE schemaname='public'\n    AND tablename IN (",
      "WHERE schemaname='public' AND tablename NOT IN ("+clearingTables+")\n    AND tablename IN (");
    context.fixtureRoles.create(kind,password);
    try { return await ownerSql('ROLE_SETUP','BEGIN;\n'+grants); }
    catch(error) { context.fixtureRoles.drop(kind); throw error; }
  }
  async function teardown(statement) {
    const pieces=statement.split(`DROP OWNED BY ${role};\nDROP ROLE ${role};`);
    if(pieces.length!==2)throw Error('PROCUREMENT_354_ROLE_MATERIAL');
    const pre=replaceOnce(pieces[0],'current_user::regrole::oid<>10','current_user::regrole::oid<>'+ownerOid);
    await ownerSql('ROLE_TEARDOWN',pre+'COMMIT;');
    context.fixtureRoles.drop(kind);
    const tail=replaceOnce(pieces[1],`ALTER DATABASE ${context.database} RESET jg.procurement_run_id;`, '');
    return ownerSql('ROLE_TEARDOWN','BEGIN;\n'+tail);
  }
  const bindRegisteredAliasOwner=statement=>replaceOnce(statement,'p.proowner=10','p.proowner='+ownerOid);
  return {setup,teardown,bindRegisteredAliasOwner};
}
module.exports={bindVoucherRole};
