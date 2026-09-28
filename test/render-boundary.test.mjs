// Verification that one failing section can't blank the whole page, AND that
// the resulting error notice actually finds its section to display in.
// Run: node test/render-boundary.test.mjs
//
// Bug 1: render() called every sub-render in sequence with no try/catch, so a
// throw in one section halted render() and nothing displayed. Fix: safeRender
// isolates each section.
//
// Bug 2 (regression found on review): safeRender's own error-notice lookup —
// document.getElementById('sec_' + name) || document.getElementById(name) —
// never matched anything. Real containers use a HYPHEN (id="sec-exercise"),
// and two of the names passed didn't even match the word ('exercises' vs
// sec-exercise, 'if' vs sec-fasting). The try/catch isolation still worked,
// but the "Couldn't load this section" warning silently never appeared.
// Fixed: lookup is 'sec-' + name, and call sites renamed to 'exercise'/'fasting'.

// ---- pure control-flow under test (kept identical to index.html, minus DOM) ----
function safeRender(name, fn, onError) {
  try { fn(); } catch (e) { if (onError) onError(name, e); }
}

// ---- host-lookup logic under test (kept identical to the fixed index.html) ----
function findHost(dom, name) {
  return dom['sec-' + name] || null;
}
// The buggy version, for contrast — proves the old lookup really did fail.
function findHostBuggy(dom, name) {
  return dom['sec_' + name] || dom[name] || null;
}

// ---- harness ----
let pass = 0, fail = 0;
function eq(name, got, want) {
  if (got === want) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}\n      got:  ${got}\n      want: ${want}`); }
}

const ran = [];
const errors = [];
const onError = (n) => errors.push(n);

// Simulate render() calling three sections where the middle one throws.
safeRender('a', () => ran.push('a'), onError);
safeRender('b', () => { ran.push('b'); throw new Error('boom'); }, onError);
safeRender('c', () => ran.push('c'), onError);

eq('all three sections were attempted', ran.join(','), 'a,b,c');
eq('the throwing section was recorded', errors.join(','), 'b');
eq('siblings after the failure still ran', ran.includes('c'), true);

// The real render() names, against a stub DOM containing only the real
// "sec-<name>" containers that exist in index.html today.
const dom = {};
['sec-exercise', 'sec-cardio', 'sec-intake', 'sec-measures', 'sec-fasting',
  'sec-mind', 'sec-routines', 'sec-timer'].forEach(id => dom[id] = { id });
const sectionNames = ['exercise', 'cardio', 'intake', 'measures', 'fasting', 'mind', 'routines', 'timer'];

console.log('\nHost-lookup regression:');
sectionNames.forEach(name => {
  eq(`fixed lookup finds host for "${name}"`, !!findHost(dom, name), true);
});
eq('buggy lookup failed for "exercise" (proves the bug was real)', findHostBuggy(dom, 'exercise'), null);
eq('buggy lookup failed for "fasting" (name mismatch: old call site used "if")', findHostBuggy(dom, 'if'), null);

// Bug 3: the notice was inserted into sec-<name>, outside the container the
// section re-renders, so it outlived recovery and stacked one per failure.
// Fix: safeRender removes any previous .render-notice before rendering.
console.log('\nNotice lifecycle:');
function safeRenderWithNotice(host, fn) {
  host.notices = host.notices.filter(n => n !== 'render-notice'); // mirrors old.remove()
  try { fn(); } catch (e) { host.notices.unshift('render-notice'); }
}
const host = { notices: [] };
safeRenderWithNotice(host, () => { throw new Error('x'); });
safeRenderWithNotice(host, () => { throw new Error('x'); });
eq('two failures show ONE notice', host.notices.length, 1);
safeRenderWithNotice(host, () => {});
eq('recovery clears the notice', host.notices.length, 0);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
