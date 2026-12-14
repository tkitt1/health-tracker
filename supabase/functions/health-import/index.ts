// Supabase Edge Function: health-import
// Receives Apple Health readings (from an iOS Shortcut) and merges them into the
// tracker's per-day data WITHOUT overwriting anything else on that day.
//
// Deploy: Supabase Dashboard → Edge Functions → Create function "health-import" → paste this.
// Secrets to set (Edge Functions → Manage secrets):
//   HEALTH_IMPORT_SECRET = a long random string (also put it in the Shortcut)
//   HEALTH_USER_ID       = your Supabase auth user id (Authentication → Users → your row → id)
// (SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected automatically.)
//
// Request body (POST, application/json):
// {
//   "secret": "….",
//   "readings": [
//     { "metric": "weight",     "date": "2026-06-17", "t": 1718600000000, "v": 78.8 },
//     { "metric": "hrv",        "date": "2026-06-17", "t": 1718600000000, "v": 55 },
//     { "metric": "vo2max",     "date": "2026-06-17", "t": 1718600000000, "v": 49.1 },
//     { "metric": "resprate",   "date": "2026-06-17", "t": 1718600000000, "v": 14.5 },
//     { "metric": "restinghr", "date": "2026-06-17", "t": 1718600000000, "v": 58 },
//     { "metric": "bodyfat",   "date": "2026-06-17", "t": 1718600000000, "v": 17.4 },
//     { "metric": "bp",         "date": "2026-06-17", "t": 1718500000000, "sys": 121, "dia": 68 },
//     { "metric": "sleep_time", "date": "2026-06-17", "t": 1718655300000, "v": "21:15" }
//   ]
// }
// sleep_time is a single "bedtime" field per day (not a growing list like the
// others) — "date" must be the EVENING the bedtime belongs to, not the morning
// the Shortcut runs (it reads last night's data at ~7am, so that's "yesterday").
// "v" is the 24h "HH:MM" string straight from the app's <input type="time">.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const IMPORT_SECRET = Deno.env.get('HEALTH_IMPORT_SECRET') || '';
const TARGET_USER_ID = Deno.env.get('HEALTH_USER_ID') || '';

const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

const ALLOWED = new Set(['weight', 'hrv', 'vo2max', 'resprate', 'restinghr', 'bodyfat', 'bp', 'sleep_time']);
const round = (n: unknown, d = 2) => {
  const f = Math.pow(10, d);
  return Math.round(Number(n) * f) / f;
};
const decimalsFor = (m: string) =>
  (m === 'hrv' ? 0 : m === 'vo2max' ? 1 : m === 'weight' ? 1 : m === 'resprate' ? 1
    : m === 'restinghr' ? 0 : m === 'bodyfat' ? 1 : 2);

function json(obj: unknown, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
}

// The Shortcut may send numbers as strings. Reject blanks, infinities, and
// second-based timestamps rather than silently storing zero or a wrong date.
function numberValue(value: unknown): number | null {
  if ((typeof value !== 'number' && typeof value !== 'string') ||
      (typeof value === 'string' && !value.trim())) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
function validTimestamp(value: unknown): number | null {
  // The iPhone Shortcut preserves the sample offset. Keep support for older
  // shortcuts that already send epoch milliseconds.
  if (typeof value === 'string' &&
      /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
      validDate(value.slice(0, 10))) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }
  const n = numberValue(value);
  return n !== null && Number.isSafeInteger(n) && n >= 100000000000 && n <= 8640000000000000 ? n : null;
}
function normalizeReading(r: any): any | null {
  if (!r || typeof r !== 'object' || !ALLOWED.has(r.metric) || !validDate(r.date)) return null;
  const t = r.t === undefined || r.t === null ? Date.parse(r.date + 'T12:00:00Z') : validTimestamp(r.t);
  if (t === null || !Number.isFinite(t)) return null;
  if (r.metric === 'sleep_time') {
    if (typeof r.v !== 'string' || !/^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(r.v)) return null;
    return { ...r, t, v: r.v.padStart(5, '0') };
  }
  if (r.metric === 'bp') {
    const sys = numberValue(r.sys), dia = numberValue(r.dia);
    return sys === null || dia === null || Math.round(sys) <= 0 || Math.round(dia) <= 0 ? null : { ...r, t, sys, dia };
  }
  const v = numberValue(r.v);
  if (v === null || v <= 0 || (r.metric === 'bodyfat' && v > 100)) return null;
  const rounded = round(v, decimalsFor(r.metric));
  return Number.isFinite(rounded) && rounded > 0 ? { ...r, t, v } : null;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  let body: any;
  try { body = await req.json(); } catch { return json({ error: 'invalid JSON' }, 400); }

  let userId: string;
  if (IMPORT_SECRET && body?.secret === IMPORT_SECRET) {
    if (!TARGET_USER_ID) return json({ error: 'HEALTH_USER_ID not configured' }, 500);
    userId = TARGET_USER_ID;
  } else if (typeof body?.secret === 'string' && /^htk_[a-f0-9]{64}$/.test(body.secret)) {
    try {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body.secret));
      const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
      const { data, error } = await admin.from('health_shortcut_keys')
        .select('user_id').eq('key_hash', hash).maybeSingle();
      if (error) return json({ error: 'authentication unavailable' }, 503);
      if (!data?.user_id) return json({ error: 'unauthorized' }, 401);
      userId = data.user_id;
    } catch {
      return json({ error: 'authentication unavailable' }, 503);
    }
  } else {
    if (!IMPORT_SECRET) return json({ error: 'import is not configured' }, 503);
    return json({ error: 'unauthorized' }, 401);
  }

  if (!Array.isArray(body.readings)) return json({ error: 'readings must be an array' }, 400);
  const readings = body.readings;
  if (!readings.length) return json({ inserted: 0, skipped: 0, message: 'no readings' });

  const byDate: Record<string, any[]> = Object.create(null);
  let inserted = 0, skipped = 0;
  for (const raw of readings) {
    const r = normalizeReading(raw);
    if (!r) { skipped++; continue; }
    (byDate[r.date] ||= []).push(r);
  }

  // Retry only conflicts. Each attempt rereads and merges the latest blob.
  // Counts are committed only after a successful write or a duplicate-only pass.
  for (const date of Object.keys(byDate)) {
    const key = 'ht_' + date;
    let completed = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const { data: rows, error: readError } = await admin.from('tracker_data')
          .select('value,updated_at').eq('user_id', userId).eq('key', key).limit(1);
        if (readError || !Array.isArray(rows)) return json({ error: 'failed to read day', inserted, skipped }, 500);
        const row = rows?.[0];
        let day: Record<string, any> = {};
        if (row) {
          try { day = JSON.parse(row.value); } catch { return json({ error: 'invalid stored day', inserted, skipped }, 500); }
          if (!day || typeof day !== 'object' || Array.isArray(day)) return json({ error: 'invalid stored day', inserted, skipped }, 500);
        }
        let dayInserted = 0, daySkipped = 0;
        const importedAt = Date.now();
        for (const r of byDate[date]) {
          const metric = r.metric;
          if (metric === 'sleep_time') {
            if (day.sleep_time) { daySkipped++; continue; }
            day.sleep_time = r.v;
            day.sleep_time_imported_at = importedAt;
            dayInserted++;
            continue;
          }
          if (day[metric] !== undefined && !Array.isArray(day[metric])) {
            return json({ error: 'invalid stored metric', inserted, skipped }, 500);
          }
          const arr: any[] = day[metric] || (day[metric] = []);
          if (arr.some((e) => e && Math.abs((Number(e.t) || 0) - r.t) < 1000)) { daySkipped++; continue; }
          const entry = metric === 'bp'
            ? { id: 'hk' + r.t, t: r.t, sys: round(r.sys, 0), dia: round(r.dia, 0), source: 'apple_health', importedAt }
            : { id: 'hk' + r.t, t: r.t, v: round(r.v, decimalsFor(metric)), source: 'apple_health', importedAt };
          arr.push(entry);
          arr.sort((a, b) => (a?.t || 0) - (b?.t || 0));
          dayInserted++;
        }
        if (!dayInserted) { skipped += daySkipped; completed = true; break; }

        const previousMs = row?.updated_at ? Date.parse(row.updated_at) : 0;
        const updatedAt = new Date(Math.max(Date.now(), Number.isFinite(previousMs) ? previousMs + 1 : 0)).toISOString();
        const value = JSON.stringify(day);
        if (row) {
          // Both writers advance the row version by at least one millisecond.
          // Never put the health record itself in the REST URL or request logs.
          let query = admin.from('tracker_data').update({ value, updated_at: updatedAt })
            .eq('user_id', userId).eq('key', key);
          query = row.updated_at === null ? query.is('updated_at', null) : query.eq('updated_at', row.updated_at);
          const { data: updated, error: writeError } = await query.select('key');
          if (writeError) return json({ error: 'failed to write day', inserted, skipped }, 500);
          if (!updated?.length) continue;
        } else {
          const { error: writeError } = await admin.from('tracker_data').insert({ user_id: userId, key, value, updated_at: updatedAt });
          if (writeError?.code === '23505') continue;
          if (writeError) return json({ error: 'failed to write day', inserted, skipped }, 500);
        }
        inserted += dayInserted;
        skipped += daySkipped;
        completed = true;
        break;
      } catch {
        return json({ error: 'database operation failed', inserted, skipped }, 500);
      }
    }
    if (!completed) return json({ error: 'day changed repeatedly; retry import', inserted, skipped }, 409);
  }
  return json({ inserted, skipped });
});
