// Verification for four small entry/data bugs. Each helper mirrors index.html.
// Run: node test/entry-fixes.test.mjs
//
// 1. entryTime: entries back-filled on a past day were stamped Date.now() (today),
//    so that day's routines could never complete. Now: the viewed day, same clock time.
// 2. custom mood ids: emoji/non-Latin names slugged to '' and all collided on 'c_'.
// 3. dayHasData: days with only scalar data (a fast, journal ticks) showed as empty.
// 4. delete confirm read e.value; entries store .v (or sys/dia, time/dist).

let passed = 0, failed = 0;
function eq(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log(`  ✗ ${name}\n      got ${g}, want ${w}`); }
}

// ---- 1. entryTime ----
function entryTime(currentDate, now) {
  const dk = d => d.toDateString();
  if (dk(currentDate) === dk(now)) return now.getTime();
  const d = new Date(currentDate);
  d.setHours(now.getHours(), now.getMinutes(), now.getSeconds(), 0);
  return d.getTime();
}
const now = new Date('2026-09-28T07:15:30');
eq('today -> now', entryTime(new Date('2026-09-28T00:00:00'), now), now.getTime());
const back = new Date(entryTime(new Date('2026-09-27T00:00:00'), now));
eq('past day -> that date', back.getDate(), 27);
eq('past day -> same clock time', [back.getHours(), back.getMinutes()], [7, 15]);

// ---- 2. custom mood id ----
let n = 0; const genId = () => 'x' + (++n);
function moodId(name) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return 'c_' + (slug ? slug + '_' : '') + genId();
}
const a = moodId('😡'), b = moodId('เครียด'), c = moodId('🤯');
eq('emoji / Thai moods get distinct ids', new Set([a, b, c]).size, 3);
eq('latin slug kept for readability', moodId('Wired Tired').startsWith('c_wired_tired_'), true);

// ---- 3. dayHasData ----
function dayHasData(d) {
  if (!d) return false;
  return Object.keys(d).some(k => {
    const v = d[k];
    if (Array.isArray(v)) return v.length > 0;
    if (k === 'timer_periods' || k === 'timer_total_work') return (v || 0) > 0;
    if (k === 'workout_notes') return !!(v && String(v).trim());
    if (typeof v === 'boolean') return v;
    if (typeof v === 'string') return v.trim() !== '';
    if (typeof v === 'number') return v > 0;
    return !!(v && typeof v === 'object');
  });
}
eq('fast-only day has data', dayHasData({ if_done: { start: 1, end: 2 } }), true);
eq('journal-only day has data', dayHasData({ journal_am: true }), true);
eq('sleep-time-only day has data', dayHasData({ sleep_time: '22:10' }), true);
eq('zeroed/empty day has no data', dayHasData({ timer_periods: 0, work_ended_at: 0, pushups: [], journal_pm: false, sleep_time: '' }), false);

// ---- 4. delete label ----
function delLabel(e) {
  const val = !e ? '' : e.v != null ? e.v
    : e.sys != null ? e.sys + '/' + e.dia
    : e.time != null ? e.time + ' min' + (e.dist ? ', ' + e.dist : '') : '';
  return val !== '' ? ' (' + val + ')' : '';
}
eq('count entry', delLabel({ v: 20 }), ' (20)');
eq('bp entry', delLabel({ sys: 120, dia: 80 }), ' (120/80)');
eq('cardio entry', delLabel({ time: 30, dist: 5.2 }), ' (30 min, 5.2)');
eq('missing entry', delLabel(undefined), '');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
