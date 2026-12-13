import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function section(start, end) {
  const i = html.indexOf(start);
  const j = html.indexOf(end, i);
  assert.ok(i >= 0 && j > i);
  return html.slice(i, j);
}

test('day snapshots last only for a synchronous paint, even after an error', () => {
  let reads = 0;
  const localStorage = {getItem(key) { return JSON.stringify({key, reads: ++reads}); }};
  const api = vm.runInNewContext(section('let renderDays = null;', 'function saveData(') +
    '({withDaySnapshot, getData})', {localStorage});
  assert.throws(() => api.withDaySnapshot(() => {
    assert.equal(api.getData('today'), api.getData('today'));
    assert.equal(api.getData('yesterday').reads, 2);
    throw Error('failed section');
  }), /failed section/);
  assert.equal(api.getData('today').reads, 3);
});

test('Apple Health history distinguishes legacy samples, confirmed imports and manual edits', () => {
  const readings = vm.runInNewContext(section('const MEASURES =', '// Mood is') +
    section('function isHealthEntry(', 'function renderHealth(') + 'healthReadings');
  const rows = readings({
    weight: [{id:'hk123', t:123}, {id:'manual', t:444}, {id:'hk456', source:'manual', t:456}],
    hrv: [{id:'hk100', t:100, importedAt:500, source:'apple_health'}],
    sleep_time: '22:00', sleep_time_imported_at: 400
  });
  assert.deepEqual(Array.from(rows, r => [r.label, r.at, !!r.legacy]),
    [['HRV',500,false], ['Bedtime',400,false], ['Weight',123,true]]);
  assert.equal(readings({sleep_time:'22:30'}).length, 0);
});

test('manual refresh distinguishes success, failure, and a session change', async () => {
  const button = {}, feedback = {};
  const context = vm.createContext({
    document: {getElementById: id => id === 'healthRefresh' ? button : feedback},
    currentUser: {id:'A'}, syncConfigured: () => true, renderHealth() {}
  });
  const refresh = vm.runInContext(section('async function refreshHealth()', 'function asOfMeta(') + 'refreshHealth', context);
  context.syncOnLogin = async () => true;
  await refresh();
  assert.match(feedback.textContent, /Cloud checked/);
  context.syncOnLogin = async () => false;
  await refresh();
  assert.match(feedback.textContent, /Couldn’t refresh/);
  context.syncOnLogin = async () => { context.currentUser = null; feedback.textContent = 'Signed out'; return true; };
  await refresh();
  assert.equal(feedback.textContent, 'Signed out');
  assert.equal(button.disabled, false);
});
