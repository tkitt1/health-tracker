// Offline regression tests for the actual Edge Function. Run: node --test test/health-import.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const source = (await readFile(new URL('../supabase/functions/health-import/index.ts', import.meta.url), 'utf8'))
  .replace(/^import\s+\{\s*createClient\s*\}\s+from\s+['"][^'"]+['"];?\s*$/m, '');
const script = stripTypeScriptTypes(source, { mode: 'strip' });
const env = { SUPABASE_URL: 'https://example.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test', HEALTH_IMPORT_SECRET: 'secret', HEALTH_USER_ID: 'user-1' };
const reading = { metric: 'weight', date: '2026-06-17', t: 1781697600000, v: 78.8 };
const key = 'ht_2026-06-17';
const version = '2026-06-17T00:00:00.000Z';

function harness(options = {}) {
  const rows = new Map(Object.entries(options.rows || {}));
  let handler, reads = 0, writes = 0;
  const client = { from(table) {
    assert.equal(table, 'tracker_data');
    return {
      select() {
        const filter = {};
        return { eq(k, v) { filter[k] = v; return this; }, async limit() {
          reads++;
          if (options.readError) return { data: null, error: { message: 'read error' } };
          const row = rows.get(filter.key);
          return { data: row ? [structuredClone(row)] : [], error: null };
        } };
      },
      update(changes) {
        const filter = {};
        return { eq(k, v) { filter[k] = v; return this; }, is(k, v) { filter[k] = v; return this; }, async select() {
          writes++;
          if (options.beforeUpdate) options.beforeUpdate({ rows, filter, writes });
          if (options.writeError) return { data: null, error: { message: 'write error' } };
          const current = rows.get(filter.key);
          if (!current || filter.user_id !== 'user-1' || 'value' in filter || current.updated_at !== filter.updated_at) return { data: [], error: null };
          rows.set(filter.key, { ...current, ...changes });
          return { data: [{ key: filter.key }], error: null };
        } };
      },
      async insert(record) {
        writes++;
        if (options.beforeInsert) options.beforeInsert({ rows, record, writes });
        if (options.writeError) return { error: { message: 'write error' } };
        if (rows.has(record.key)) return { error: { code: '23505' } };
        rows.set(record.key, { value: record.value, updated_at: record.updated_at });
        return { error: null };
      }
    };
  } };
  vm.runInNewContext(script, { Deno: { env: { get: k => env[k] }, serve: fn => { handler = fn; } }, createClient: () => client, Response, Request, URL, console });
  return {
    rows, get reads() { return reads; }, get writes() { return writes; },
    async request(readings) {
      const req = new Request('https://example.invalid/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret: 'secret', readings }) });
      const response = await handler(req);
      return { status: response.status, body: await response.json() };
    }
  };
}
const stored = value => ({ value: JSON.stringify(value), updated_at: version });
const day = h => JSON.parse(h.rows.get(key).value);

test('read errors stop before any write', async () => {
  const h = harness({ readError: true }); const r = await h.request([reading]);
  assert.equal(r.status, 500); assert.equal(h.writes, 0); assert.equal(r.body.inserted, 0);
});
test('corrupt or non-object existing data is never overwritten', async () => {
  for (const value of ['{broken', 'null', '[]', '42']) {
    const h = harness({ rows: { [key]: { value, updated_at: version } } });
    const r = await h.request([reading]); assert.equal(r.status, 500); assert.equal(h.writes, 0); assert.equal(h.rows.get(key).value, value);
  }
});
test('write errors return a failure without reporting an insert', async () => {
  for (const rows of [{}, { [key]: stored({ note: 'keep' }) }]) {
    const h = harness({ rows, writeError: true }); const r = await h.request([reading]);
    assert.equal(r.status, 500); assert.equal(r.body.inserted, 0);
  }
});
test('blank, malformed, and nonfinite values are skipped', async () => {
  for (const v of ['', ' ', null, false, 'nope', 'Infinity', -2, 0, 1e308]) {
    const h = harness(); const r = await h.request([{ ...reading, v }]);
    assert.equal(r.body.skipped, 1, `value ${JSON.stringify(v)}`); assert.equal(h.writes, 0);
  }
  const h = harness(); const r = await h.request([{ ...reading, metric: 'bp', sys: '', dia: 70 }]);
  assert.equal(r.body.skipped, 1); assert.equal(h.writes, 0);
});
test('invalid calendar dates and invalid supplied timestamps are skipped', async () => {
  for (const change of [{ date: '2026-02-30' }, { date: '2026-13-01' }, { date: 'not-a-date' }, { t: '' }, { t: 1781697600 }, { t: -1 }, { t: 1781697600000.5 }, { t: 'Infinity' }]) {
    const h = harness(); const r = await h.request([{ ...reading, ...change }]);
    assert.equal(r.body.skipped, 1, JSON.stringify(change)); assert.equal(h.writes, 0);
  }
  const h = harness(); await h.request([{ ...reading, date: '2024-02-29' }]); assert.equal(h.writes, 1);
});
test('bedtime validates clock time and marks only new values', async () => {
  for (const v of ['24:00', '12:60', '1:9', '']) {
    const h = harness(); const r = await h.request([{ ...reading, metric: 'sleep_time', v }]); assert.equal(r.body.skipped, 1); assert.equal(h.writes, 0);
  }
  const h = harness(); const r = await h.request([{ ...reading, metric: 'sleep_time', v: '21:15' }]);
  assert.equal(r.body.inserted, 1); assert.equal(day(h).sleep_time, '21:15'); assert.ok(Number.isSafeInteger(day(h).sleep_time_imported_at));
  const h2 = harness({ rows: { [key]: stored({ sleep_time: '22:30', other: 'keep' }) } });
  const r2 = await h2.request([{ ...reading, metric: 'sleep_time', v: '21:15' }]); assert.equal(r2.body.skipped, 1); assert.equal(h2.writes, 0);
});
test('legacy timestamp duplicates do not write or add provenance', async () => {
  const old = { weight: [{ id: 'legacy', t: reading.t + 999, v: 77 }], note: 'keep' };
  const h = harness({ rows: { [key]: stored(old) } }); const r = await h.request([reading]);
  assert.equal(r.body.inserted, 0); assert.equal(r.body.skipped, 1); assert.equal(h.writes, 0); assert.deepEqual(day(h), old);
});
test('valid numeric string merges without changing legacy entries', async () => {
  const old = { note: 'keep', weight: [{ id: 'manual', t: reading.t - 5000, v: 77 }] };
  const h = harness({ rows: { [key]: stored(old) } }); const r = await h.request([{ ...reading, v: '78.86', t: String(reading.t) }]);
  assert.equal(r.status, 200); assert.equal(r.body.inserted, 1); assert.equal(day(h).note, 'keep'); assert.deepEqual(day(h).weight[0], old.weight[0]);
  const item = day(h).weight[1]; assert.equal(item.id, 'hk' + reading.t); assert.equal(item.v, 78.9); assert.equal(item.source, 'apple_health'); assert.ok(Number.isSafeInteger(item.importedAt));
});
test('legacy missing timestamp falls back to noon UTC and bp is rounded', async () => {
  const h = harness(); const { t, ...noTime } = reading; const r = await h.request([{ ...noTime, metric: 'bp', sys: '121.4', dia: 68.6 }]);
  assert.equal(r.status, 200); const entry = day(h).bp[0]; assert.equal(entry.t, Date.parse('2026-06-17T12:00:00Z')); assert.equal(entry.sys, 121); assert.equal(entry.dia, 69); assert.equal(entry.source, 'apple_health');
});
test('existing invalid metric shape is not overwritten', async () => {
  const h = harness({ rows: { [key]: stored({ weight: 'legacy value' }) } }); const r = await h.request([reading]);
  assert.equal(r.status, 500); assert.equal(h.writes, 0); assert.equal(day(h).weight, 'legacy value');
});
test('conflicting update rereads and preserves concurrent data without URL-encoding health data', async () => {
  const h = harness({ rows: { [key]: stored({ note: 'original' }) }, beforeUpdate({ rows, writes }) {
    if (writes === 1) rows.set(key, { ...stored({ note: 'concurrent', extra: 42 }), updated_at: '2026-06-17T00:00:00.001Z' });
  } });
  const r = await h.request([reading]); assert.equal(r.status, 200); assert.equal(r.body.inserted, 1); assert.equal(h.reads, 2); assert.equal(day(h).note, 'concurrent'); assert.equal(day(h).extra, 42); assert.equal(day(h).weight.length, 1);
});
test('conflicting insert rereads and merges concurrent row', async () => {
  const h = harness({ beforeInsert({ rows, writes }) { if (writes === 1) rows.set(key, stored({ note: 'concurrent' })); } });
  const r = await h.request([reading]); assert.equal(r.status, 200); assert.equal(r.body.inserted, 1); assert.equal(day(h).note, 'concurrent'); assert.equal(day(h).weight.length, 1);
});
test('concurrent duplicate becomes a no-op on retry', async () => {
  const h = harness({ beforeInsert({ rows, writes }) { if (writes === 1) rows.set(key, stored({ weight: [{ id: 'manual', t: reading.t, v: 80 }] })); } });
  const r = await h.request([reading]); assert.equal(r.status, 200); assert.equal(r.body.inserted, 0); assert.equal(r.body.skipped, 1); assert.equal(h.writes, 1);
});
test('repeated conflicts stop and return 409', async () => {
  const h = harness({ rows: { [key]: stored({ note: 'original' }) }, beforeUpdate({ rows, writes }) { rows.set(key, { ...stored({ note: String(writes) }), updated_at: new Date(Date.parse(version) + writes).toISOString() }); } });
  const r = await h.request([reading]); assert.equal(r.status, 409); assert.equal(r.body.inserted, 0); assert.equal(h.writes, 4); assert.equal(day(h).note, '4');
});
test('successful earlier dates remain reported if a later day fails', async () => {
  const later = { ...reading, date: '2026-06-18' };
  const h = harness({ rows: { 'ht_2026-06-18': { value: '{bad', updated_at: version } } });
  const r = await h.request([reading, later]); assert.equal(r.status, 500); assert.equal(r.body.inserted, 1); assert.equal(h.writes, 1); assert.equal(day(h).weight.length, 1);
});

test('a stringified readings array returns an actionable client error', async () => {
  const h = harness();
  const result = await h.request(JSON.stringify([reading]));
  assert.equal(result.status, 400);
  assert.equal(h.reads, 0);
});

test('iPhone ISO timestamp respects its UTC offset and deduplicates epoch input', async () => {
  const h = harness();
  const iso = '2026-06-17T08:15:00+07:00';
  const result = await h.request([{ ...reading, t: iso }, { ...reading, t: Date.parse(iso) },
    { ...reading, t: '2026-02-30T08:15:00+07:00' }]);
  assert.equal(result.body.inserted, 1);
  assert.equal(result.body.skipped, 2);
  assert.equal(day(h).weight[0].t, 1781658900000);
});
