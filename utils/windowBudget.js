"use strict";

// Entries are bounded by the global limit and charged before starting work.
function createWindowBudget({ windowMs, perKey, total, now = Date.now }) {
  let entries = [];
  return {
    take(keys, reserved = 0) {
      const time = now();
      entries = entries.filter(entry => entry.expires > time);
      if (entries.length >= total - reserved) return false;
      const owners = new Set(keys);
      if ([...owners].some(key => entries.filter(entry => entry.owners.has(key)).length >= perKey)) return false;
      entries.push({ owners, expires: time + windowMs });
      return true;
    },
  };
}

module.exports = { createWindowBudget };
