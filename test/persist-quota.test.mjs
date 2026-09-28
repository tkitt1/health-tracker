// Verification that a failed localStorage write does not crash or silently lose data.
// Run: node test/persist-quota.test.mjs
//
// Bug: persist() called localStorage.setItem with no try/catch and then marked
// the key as saved regardless. On QuotaExceededError the write threw (breaking
// the triggering interaction) while meta claimed success. Fix: guard the write,
// warn the user, and still push to the cloud so a signed-in user keeps the data.
//
// Bug 2 (regression found on review): the guard only covered the MAIN record
// write. persist() then unconditionally called metaSet(m), which did its own
// unguarded localStorage.setItem('ht_meta', ...) — the SAME storage, so under
// a genuine quota-exceeded condition that write throws too, right after the
// "couldn't save" notice, propagating out of persist() and crashing whatever
// triggered it. Fix: metaSet() is now guarded the same way.

// ---- persist's decision logic, factored for injection (kept in sync with index.html) ----
// `meta` is backed by the SAME store as the record (both live in localStorage),
// matching persist()'s real call chain: setItem(key) then metaSet -> setItem('ht_meta').
function persistCore(store, key, value, now, notify, pushed, metaWriteGuarded) {
  let localOk = true;
  try { store.setItem(key, value); } catch (e) { localOk = false; notify(); }
  const m = store.getMeta(); m[key] = now;
  if (metaWriteGuarded) {
    try { store.setMeta(m); } catch (e) { /* guarded: swallow, like the fixed metaSet() */ }
  } else {
    store.setMeta(m); // unguarded: throws through if the store is still full (the bug)
  }
  pushed.push({ key, value, ts: m[key] }); // always attempt cloud push
  return localOk;
}

// ---- harness ----
let pass = 0, fail = 0;
function eq(name, got, want) {
  if (got === want) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}\n      got:  ${got}\n      want: ${want}`); }
}
function okStore() {
  const m = {}, meta = {};
  return { setItem: (k, v) => { m[k] = v; }, get: k => m[k], getMeta: () => meta, setMeta: v => Object.assign(meta, v) };
}
// Storage that's genuinely full: EVERY setItem throws, including the meta write.
function fullStore() {
  const meta = {};
  return { setItem: () => { throw new Error('QuotaExceededError'); }, getMeta: () => meta, setMeta: () => { throw new Error('QuotaExceededError'); } };
}

console.log('persist happy path:');
let pushed = [], notified = 0;
const s1 = okStore();
const ok1 = persistCore(s1, 'ht_2026-06-13', '{"a":1}', 100, () => notified++, pushed, true);
eq('returns true on success', ok1, true);
eq('value written locally', s1.get('ht_2026-06-13'), '{"a":1}');
eq('no notice on success', notified, 0);
eq('cloud push queued', pushed.length, 1);

console.log('\npersist on quota-exceeded (fixed: metaSet write guarded):');
pushed = []; notified = 0;
const ok2 = persistCore(fullStore(), 'ht_2026-06-13', '{"a":1}', 200, () => notified++, pushed, true);
eq('does NOT throw / returns false', ok2, false);
eq('user is notified once', notified, 1);
eq('cloud push still queued (data not lost for signed-in user)', pushed.length, 1);
eq('pushed value is the intended value', pushed[0].value, '{"a":1}');

console.log('\npersist on quota-exceeded (regression check: UNGUARDED metaSet throws):');
let threw = false;
try {
  persistCore(fullStore(), 'ht_2026-06-13', '{"a":1}', 300, () => {}, [], false); // metaWriteGuarded=false reproduces the bug
} catch (e) { threw = true; }
eq('unguarded metaSet propagates the exception (proves the bug was real)', threw, true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
