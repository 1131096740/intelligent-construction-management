'use strict';
function record(primary,failures) {
  if (primary) {
    if(failures.length) primary.cleanupFailures=[...(primary.cleanupFailures??[]),...failures];
    throw primary;
  }
  if(failures.length) throw Object.assign(new Error('BACKUP_CLEANUP_FAILED'),{cleanupFailures:failures});
}
function finishSync(primary,actions) {
  const failures=[];
  for(const [label,action] of actions) try { action(); } catch { failures.push(label); }
  record(primary,failures);
}
async function finishAsync(primary,actions) {
  const failures=[];
  for(const [label,action] of actions) try { await action(); } catch { failures.push(label); }
  record(primary,failures);
}
module.exports={finishSync,finishAsync};
