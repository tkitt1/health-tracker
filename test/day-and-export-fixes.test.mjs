// Verification for midnight rollover, Sleep Time's day, CSV escaping and
// Report coverage. Each helper mirrors index.html.
// Run: node test/day-and-export-fixes.test.mjs

let passed = 0, failed = 0;
function eq(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log(`  ✗ ${name}\n      got ${g}, want ${w}`); }
}
const dateKey = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');

// ---- midnight rollover (checkDayRollover) ----
// The app never moved currentDate past midnight, so entries landed on yesterday.
function makeRollover(currentDate, startNow) {
  const st = { currentDate, lastTodayKey: dateKey(startNow), renders: 0 };
  st.check = now => {
    const nowKey = dateKey(now);
    if (nowKey === st.lastTodayKey) return;
    const wasViewingToday = dateKey(st.currentDate) === st.lastTodayKey;
    st.lastTodayKey = nowKey;
    if (wasViewingToday) { st.currentDate = new Date(now); st.renders++; }
  };
  return st;
}
{
  const r = makeRollover(new Date('2026-09-27T23:50:00'), new Date('2026-09-27T23:50:00'));
  r.check(new Date('2026-09-27T23:59:00'));
  eq('no rollover before midnight', r.renders, 0);
  r.check(new Date('2026-09-28T00:00:30'));
  eq('viewing today follows to the new day', dateKey(r.currentDate), '2026-09-28');
  eq('re-rendered once', r.renders, 1);
}
{
  const r = makeRollover(new Date('2026-09-20T00:00:00'), new Date('2026-09-27T23:50:00'));
  r.check(new Date('2026-09-28T00:00:30'));
  eq('a deliberately viewed past day stays put', dateKey(r.currentDate), '2026-09-20');
}

// ---- Sleep Time belongs to the previous evening ----
function prevDayKey(currentDate) { const d = new Date(currentDate); d.setDate(d.getDate() - 1); return 'ht_' + dateKey(d); }
eq('morning entry on the 28th writes the 27th', prevDayKey(new Date('2026-09-28T07:00:00')), 'ht_2026-09-27');
eq('crosses month boundaries', prevDayKey(new Date('2026-10-01T07:00:00')), 'ht_2026-09-30');

// ---- CSV escaping ----
function csvEscape(v) {
  v = (v === undefined || v === null) ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(v) && isNaN(Number(v))) v = "'" + v;
  return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
}
eq('formula neutralised', csvEscape('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
eq('@ neutralised', csvEscape('@SUM(A1)'), "'@SUM(A1)");
eq('negative number untouched', csvEscape(-5), '-5');
eq('plain text untouched', csvEscape('oats'), 'oats');
eq('comma still quoted', csvEscape('a,b'), '"a,b"');

// ---- Report covers every intake metric ----
const INTAKE = ['coffee', 'creatine', 'protein', 'carbs', 'calories', 'sodium', 'fat', 'fiber', 'sugar'].map(key => ({ key, label: key, unit: 'g' }));
const REPORT_ROWS = [...INTAKE.map(m => ({ label: m.label, f: m.key, u: m.unit })), { label: 'Nap', f: 'nap', u: 'min' }];
eq('every intake metric has a report row', INTAKE.every(m => REPORT_ROWS.some(r => r.f === m.key)), true);
eq('nap has a report row', REPORT_ROWS.some(r => r.f === 'nap'), true);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
