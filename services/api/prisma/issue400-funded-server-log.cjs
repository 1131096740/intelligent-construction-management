'use strict';

// The input remains private. Return only counts of two fixed PostgreSQL errors.
module.exports = function classifyFundedServerLog(text) {
  const lines = text.split(/\r?\n/u);
  return {
    sourceCapacity: lines.filter(line => /^NATIVE_TASK16 \[\d+\] ERROR:\s+registered payment exceeds its unambiguous source capacity\s*$/u.test(line)).length,
    accountCapacity: lines.filter(line => /^NATIVE_TASK16 \[\d+\] ERROR:\s+registered payment exceeds the confirmed account capacity\s*$/u.test(line)).length
  };
};
