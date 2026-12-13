// Exercise the actual inline sync functions with an offline Supabase mock.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const source = html.slice(html.indexOf('    const LOCAL_ONLY_KEYS ='), html.indexOf('    async function initSync()'));
const stamp = n => new Date(n).toISOString();
const day = 'ht_2026-12-14';
const entry = (id, v = 1) => ({ id, t: 1, v });

function createStorage() {
  const data = {};
  let failWrites = false;
  return new Proxy({
    failWrites(value) { failWrites = value; },
    getItem(k) { return Object.hasOwn(data, k) ? data[k] : null; },
    setItem(k, v) { if (failWrites) throw new Error('quota'); data[k] = String(v); },
    removeItem(k) { delete data[k]; }
  }, { ownKeys: () => Reflect.ownKeys(data), getOwnPropertyDescriptor: (_, k) => Object.hasOwn(data, k) ? { enumerable: true, configurable: true, value: data[k] } : undefined });
}

function mockDb(initial = []) {
  const rows = new Map(initial.map(r => [`${r.user_id}/${r.key}`, { ...r }]));
  const state = { rows, pulls: 0, pullFilters: [], writes: 0, beforePull: null, beforeWrite: null, failPull: null, failWrite: null };
  const client = { from(table) {
    assert.equal(table, 'tracker_data');
    let action = 'select', columns, body, filters = {}, start = 0, end = 499;
    const q = {
      select(fields) { columns = fields; return q; }, in(k, keys) { filters.keys = keys; return q; }, order(k) { assert.equal(k, 'key'); return q; },
      range(a, b) { start = a; end = b; return q; },
      eq(k, v) { filters[k] = v; return q; },
      update(v) { action = 'update'; body = v; return q; },
      insert(v) { action = 'insert'; body = v; return q; },
      upsert(v) { action = 'upsert'; body = v; return q; },
      async then(resolve, reject) {
        try {
          if (action === 'select') {
            state.pulls++; state.pullFilters.push({ ...filters, columns });
            if (state.beforePull) await state.beforePull();
            if (state.failPull) return resolve({ error: state.failPull });
            const data = [...rows.values()].filter(r => r.user_id === filters.user_id && (!filters.key || r.key === filters.key) && (!filters.keys || filters.keys.includes(r.key))).sort((a,b) => a.key.localeCompare(b.key)).slice(start, end + 1).map(r => columns === 'key,updated_at' ? {key:r.key,updated_at:r.updated_at} : { ...r });
            return resolve({ data, error: null });
          }
          state.writes++;
          if (state.beforeWrite) await state.beforeWrite(action, body, filters);
          if (state.failWrite) return resolve({ error: state.failWrite });
          if (action === 'update') {
            const id = `${filters.user_id}/${filters.key}`, row = rows.get(id);
            if (!row || row.updated_at !== filters.updated_at) return resolve({ data: [], error: null });
            rows.set(id, { ...row, ...body }); return resolve({ data: [{ key: filters.key }], error: null });
          }
          const id = `${body.user_id}/${body.key}`;
          if (action === 'insert' && rows.has(id)) return resolve({ error: { code: '23505' } });
          rows.set(id, { ...body }); return resolve({ data: [{ key: body.key }], error: null });
        } catch (e) { reject(e); }
      }
    };
    return q;
  } };
  return { client, state };
}

function setup(rows = []) {
  const { client, state } = mockDb(rows);
  const localStorage = createStorage();
  const context = vm.createContext({ localStorage, renderDays: null, console: { warn() {} }, document: { getElementById: () => null }, setTimeout, clearTimeout, updateAuthBar() {}, render() {} });
  vm.runInContext(`let sb = null, currentUser = null;\n${source}\n globalThis.api = { syncOnLogin, persist, pushKey, setUser: u => currentUser = u, setClient: c => sb = c };`, context);
  context.api.setClient(client); context.api.setUser({ id: 'a' });
  return { api: context.api, localStorage, state };
}
const row = (key, value, ms = 1000, user_id = 'a') => ({ user_id, key, value, updated_at: stamp(ms) });

// Queueing two callers should share all pages, including the final short page.
test('single-flight pulls every ordered page once', async () => {
  const rows = Array.from({ length: 1201 }, (_, i) => row(`ht_k${String(i).padStart(4, '0')}`, String(i)));
  const { api, state, localStorage } = setup(rows);
  const [a, b] = await Promise.all([api.syncOnLogin(), api.syncOnLogin()]);
  assert.equal(a, true); assert.equal(b, true); assert.equal(state.pulls, 3);
  assert.equal(localStorage.getItem('ht_k1200'), '1200');
});

test('identical day is not rewritten or canonicalized', async () => {
  const value = '{ "water": [{"id":"x","t":1,"v":1}] }';
  const { api, state, localStorage } = setup([row(day, value)]);
  localStorage.setItem(day, value);
  assert.equal(await api.syncOnLogin(), true);
  assert.equal(state.writes, 0); assert.equal(localStorage.getItem(day), value);
});

test('deleting an entry remains deleted after a normal push', async () => {
  const value = JSON.stringify({ water: [entry('delete'), entry('keep')] });
  const { api, state, localStorage } = setup([row(day, value)]);
  assert.equal(await api.syncOnLogin(), true);
  const edited = JSON.stringify({ water: [entry('keep')] });
  localStorage.setItem(day, edited);
  localStorage.setItem('ht_meta', JSON.stringify({ [day]: Date.now() }));
  assert.equal(await api.pushKey(day, edited, Date.now()), true);
  assert.deepEqual(JSON.parse(state.rows.get(`a/${day}`).value).water.map(e => e.id), ['keep']);
});

test('conditional conflict retries and preserves a new import, a manual edit, and a deletion', async () => {
  const value = JSON.stringify({ note: 'old', water: [entry('delete'), entry('edit', 1)] });
  const { api, state, localStorage } = setup([row(day, value)]);
  assert.equal(await api.syncOnLogin(), true);
  const edited = JSON.stringify({ note: 'manual', water: [entry('edit', 5)] });
  localStorage.setItem(day, edited); localStorage.setItem('ht_meta', JSON.stringify({ [day]: Date.now() }));
  let injected = false;
  state.beforeWrite = async action => {
    if (action !== 'update' || injected) return;
    injected = true;
    state.rows.set(`a/${day}`, row(day, JSON.stringify({ note: 'old', water: [entry('delete'), entry('edit', 1), entry('apple')] }), Date.now() + 1000));
  };
  assert.equal(await api.pushKey(day, edited, Date.now()), true);
  const cloud = JSON.parse(state.rows.get(`a/${day}`).value);
  assert.equal(cloud.note, 'manual');
  const result = cloud.water;
  assert.deepEqual(result.map(e => e.id), ['apple', 'edit']);
  assert.equal(result.find(e => e.id === 'edit').v, 5);
  assert.deepEqual(JSON.parse(localStorage.getItem(day)).water, result);
  assert.equal(state.writes, 2);
});

test('reports failures and does not apply a pull after an account switch', async () => {
  const { api, state, localStorage } = setup([row(day, '{}')]);
  state.failPull = new Error('offline');
  assert.equal(await api.syncOnLogin(), false);
  state.failPull = null;
  let release, entered;
  const waiting = new Promise(r => { release = r; });
  const started = new Promise(r => { entered = r; });
  state.beforePull = async () => { entered(); await waiting; };
  const sync = api.syncOnLogin(); await started;
  api.setUser({ id: 'b' }); release();
  assert.equal(await sync, false); assert.equal(localStorage.getItem(day), null);
});

test('write errors are returned as failure', async () => {
  const { api, state, localStorage } = setup();
  localStorage.setItem(day, JSON.stringify({ water: [entry('x')] }));
  state.failWrite = new Error('write failed');
  assert.equal(await api.syncOnLogin(), false);
});


test('a day edit fetches just that day, not the full history', async () => {
  const value = JSON.stringify({ water: [entry('x')] });
  const { api, state, localStorage } = setup([row(day, value), row('ht_other', 'other')]);
  localStorage.setItem(day, value);
  assert.equal(await api.pushKey(day, value, Date.now()), true);
  assert.equal(state.pulls, 1);
  assert.equal(state.pullFilters[0].key, day);
  assert.equal(localStorage.getItem('ht_other'), null);
});

test('a full sync joining a day pull waits for a full history pass', async () => {
  const value = JSON.stringify({ water: [entry('x')] });
  const { api, state, localStorage } = setup([row(day, value), row('ht_other', 'other')]);
  localStorage.setItem(day, value);
  let release, entered;
  const waiting = new Promise(r => { release = r; });
  const started = new Promise(r => { entered = r; });
  state.beforePull = async () => { if (state.pulls === 1) { entered(); await waiting; } };
  const daySync = api.pushKey(day, value, Date.now()); await started;
  const fullSync = api.syncOnLogin(); release();
  assert.equal(await daySync, true); assert.equal(await fullSync, true);
  assert.equal(state.pulls, 2); assert.equal(localStorage.getItem('ht_other'), 'other');
});

test('a quota-failed local save is still sent safely to cloud and reports failure', async () => {
  const original = JSON.stringify({ water: [entry('old')] });
  const edited = JSON.stringify({ water: [entry('old'), { ...entry('new'), t: 2 }] });
  const { api, state, localStorage } = setup([row(day, original)]);
  assert.equal(await api.syncOnLogin(), true);
  localStorage.failWrites(true);
  assert.equal(await api.pushKey(day, edited, Date.now()), false);
  assert.deepEqual(JSON.parse(state.rows.get(`a/${day}`).value).water.map(e => e.id), ['old', 'new']);
  localStorage.failWrites(false);
  assert.equal(await api.syncOnLogin(), true);
  assert.deepEqual(JSON.parse(localStorage.getItem(day)).water.map(e => e.id), ['old', 'new']);
});


test('corrupt local or remote day data is never overwritten', async () => {
  for (const [local, remote] of [['{broken', '{}'], ['{}', '{broken'], ['{}', null]]) {
    const { api, state, localStorage } = setup([row(day, remote)]);
    localStorage.setItem(day, local);
    assert.equal(await api.syncOnLogin(), false);
    assert.equal(localStorage.getItem(day), local);
    assert.equal(state.rows.get(`a/${day}`).value, remote);
    assert.equal(state.writes, 0);
  }
});


test('repeat refresh downloads only changed rows, including a backfilled older day', async () => {
  const past = 'ht_2026-12-01';
  const { api, state, localStorage } = setup([row(day, '{}'), row(past, '{}')]);
  assert.equal(await api.syncOnLogin(), true);
  assert.equal(await api.syncOnLogin(), true);
  assert.equal(state.pulls, 2);
  assert.equal(state.pullFilters[1].columns, 'key,updated_at');
  state.rows.set('a/' + past, row(past, '{"weight":[{"id":"hk123","v":70}]}', 900));
  assert.equal(await api.syncOnLogin(), true);
  assert.deepEqual([...state.pullFilters[3].keys], [past]);
  assert.equal(JSON.parse(localStorage.getItem(past)).weight[0].v, 70);
});
