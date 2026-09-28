// Verification for three Work Timer day-boundary bugs. Mirrors the relevant
// parts of updateTimerLive / skipPhase / endWorkDay / saveTimer in index.html.
// Run: node test/timer-day-fixes.test.mjs
//
// 1. End Day zeroed the period log, so any later saveTimer (Start, Reset, edit)
//    mirrored 0 over the day's recorded total. Now the log is kept; it resets on
//    its own when the date changes.
// 2. A timer left running overnight credited yesterday's finished period to
//    TODAY (the day reset ran first). Now it's credited to the old day, then stopped.
// 3. Skip on a never-started work period logged a 0-min period. Now <1 min logs nothing.

const WORK_DURATION = 25 * 60, PERIODS_BEFORE_LONG = 4;
const phaseDur = p => p === 'work' ? WORK_DURATION : p === 'long-break' ? 900 : 300;
let nextId = 1; const genId = () => 'id' + nextId++;

function makeEnv(now, today) {
  const days = {}; // dateKey -> {timer_periods, timer_total_work}
  const env = { now, today, days };
  env.mirrorDailyStats = t => { days[t.day] = { timer_periods: t.periods || 0, timer_total_work: t.workSeconds || 0 }; };
  env.saveTimer = t => env.mirrorDailyStats(t);
  env.syncDerived = t => { t.periods = t.periodLog.length; t.workSeconds = t.periodLog.reduce((s, p) => s + p.mins * 60, 0); };
  env.advanceTimer = t => {
    if (t.phase === 'work') {
      t.periodLog.push({ id: genId(), t: t.endsAt, mins: WORK_DURATION / 60 });
      env.syncDerived(t);
      t.phase = (t.periods % PERIODS_BEFORE_LONG === 0) ? 'long-break' : 'short-break';
    } else t.phase = 'work';
    t.endsAt = t.endsAt + phaseDur(t.phase) * 1000;
  };
  // Day-rollover branch of updateTimerLive.
  env.rollover = t => {
    if (t.day !== env.today) {
      if (t.running && t.day) {
        if (t.phase === 'work' && env.now >= t.endsAt) { env.advanceTimer(t); env.mirrorDailyStats(t); }
        t.running = false; t.started = false; t.endsAt = 0; t.phase = 'work'; t.remaining = WORK_DURATION;
      }
      t.day = env.today; t.periods = 0; t.workSeconds = 0; t.periodLog = []; t.dayEnded = false;
    }
  };
  env.skipPhase = (t, remainingSec) => {
    if (t.phase === 'work') {
      const workedSec = Math.max(0, phaseDur('work') - remainingSec);
      if (workedSec >= 60) {
        t.periodLog.push({ id: genId(), t: env.now, mins: Math.round(workedSec / 60) });
        env.syncDerived(t);
        t.phase = (t.periods % PERIODS_BEFORE_LONG === 0) ? 'long-break' : 'short-break';
      }
    } else t.phase = 'work';
    t.running = false; t.started = false; t.remaining = phaseDur(t.phase); t.endsAt = 0;
    env.saveTimer(t);
  };
  env.endWorkDay = t => {
    t.running = false; t.started = false; t.dayEnded = true; t.endedPeriods = t.periods;
    t.phase = 'work'; t.remaining = WORK_DURATION; t.endsAt = 0;
    env.saveTimer(t);
  };
  env.resetTimer = t => { t.phase = 'work'; t.running = false; t.started = false; t.remaining = WORK_DURATION; env.saveTimer(t); };
  return env;
}

let passed = 0, failed = 0;
function eq(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log(`  ✗ ${name}\n      got ${g}, want ${w}`); }
}
const log = n => Array.from({ length: n }, (_, i) => ({ id: 'p' + i, t: 1, mins: 25 }));

// 1. End Day then Reset / Start keeps the recorded total.
{
  const env = makeEnv(0, '2026-09-28');
  const t = { day: '2026-09-28', phase: 'work', periodLog: log(8), running: false, started: true };
  env.syncDerived(t);
  env.endWorkDay(t);
  eq('End Day records 8 periods', env.days['2026-09-28'], { timer_periods: 8, timer_total_work: 12000 });
  env.resetTimer(t);
  eq('Reset after End Day keeps 8 periods', env.days['2026-09-28'], { timer_periods: 8, timer_total_work: 12000 });
}

// 2. Overnight abandoned timer credits the OLD day, not today.
{
  const yEnds = Date.parse('2026-09-27T17:25:00');
  const env = makeEnv(Date.parse('2026-09-28T09:00:00'), '2026-09-28');
  const t = { day: '2026-09-27', phase: 'work', periodLog: log(2), running: true, started: true, endsAt: yEnds };
  env.syncDerived(t);
  env.rollover(t);
  eq('yesterday gets the finished period', env.days['2026-09-27'].timer_periods, 3);
  eq('today starts with 0 periods', t.periods, 0);
  eq('timer is stopped', t.running, false);
  eq('timer back on work phase', t.phase, 'work');
}

// 2b. Overnight timer paused on a break: nothing credited, just stopped.
{
  const env = makeEnv(Date.parse('2026-09-28T09:00:00'), '2026-09-28');
  const t = { day: '2026-09-27', phase: 'short-break', periodLog: log(1), running: true, started: true, endsAt: 1 };
  env.syncDerived(t);
  env.rollover(t);
  eq('break-phase rollover credits nothing', env.days['2026-09-27'], undefined);
  eq('today empty', t.periodLog.length, 0);
}

// 3. Skip on a fresh work period logs nothing.
{
  const env = makeEnv(0, '2026-09-28');
  const t = { day: '2026-09-28', phase: 'work', periodLog: [], running: false, started: false };
  env.skipPhase(t, WORK_DURATION);
  eq('fresh skip logs no period', t.periodLog.length, 0);
  eq('fresh skip stays on work', t.phase, 'work');
}
// 3b. Skip after 10 minutes of work logs a 10-min period.
{
  const env = makeEnv(0, '2026-09-28');
  const t = { day: '2026-09-28', phase: 'work', periodLog: [], running: true, started: true };
  env.skipPhase(t, WORK_DURATION - 600);
  eq('10-min skip logs 10 min', t.periodLog.map(p => p.mins), [10]);
  eq('then goes to short break', t.phase, 'short-break');
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
