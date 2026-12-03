'use strict';
// A diagnostic only: every retry must start a new service transaction.
// Callbacks expose fixed classifications and ACL differences, never raw errors.
async function diagnose({ groups, attempt, grant, restore }) {
  const allowed = new Map(Object.entries(groups));
  const changed = [];
  const events = [];
  let outcome = 'INCOMPLETE', cleanup = 'OK', firstFailure;
  try {
    for (;;) {
      let result;
      try { result = await attempt(); } catch { outcome = 'ATTEMPT_ERROR'; break; }
      if (result?.kind === 'PASS') { outcome = 'PATH_COMPLETED'; break; }
      if (result?.kind !== 'DENIED' || result.code !== '42501') { outcome = 'OTHER_FAILURE'; break; }
      const object = result.object;
      firstFailure ??= { code: '42501', object: allowed.has(object) ? object : 'UNKNOWN' };
      if (!allowed.has(object)) { outcome = 'UNKNOWN_OBJECT'; break; }
      if (changed.some(entry => entry.object === object)) { outcome = 'REPEATED_DENIAL'; break; }
      // Record an attempted grant before invoking it: a partially successful
      // grant must still be undone if the callback throws.
      const entry = { object, difference: null };
      changed.push(entry);
      try {
        entry.difference = await grant(object);
        if (!Array.isArray(entry.difference) || entry.difference.length === 0) { outcome = 'NO_DIFFERENCE'; break; }
        if (entry.difference.some(column => !allowed.get(object).includes(column))) { outcome = 'INVALID_DIFFERENCE'; break; }
        events.push({ object, difference: entry.difference });
      } catch { outcome = 'GRANT_ERROR'; break; }
    }
  } finally {
    // restore must compare the complete pre-grant snapshot, including after
    // partial grant failures; no exception text is returned.
    try { if (!(await restore())) cleanup = 'MISMATCH'; } catch { cleanup = 'ERROR'; }
  }
  return { outcome, cleanup, events, ...(firstFailure && { firstFailure }) };
}
module.exports = { diagnose };
