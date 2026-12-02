// Admin-PIN vergessen: Notfall-Code des Anbieters (nur dieses Gerät, nur diese Anfrage) + Lizenz-Ablaufwarnung.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { init, dispatch } from '../app/core/api.js';
import { nodeDriver } from './node-driver.js';
import { activateDevice, makeCode, makeResetCode } from './license-helper.mjs';
import { licenseWarning } from '../app/shared/core.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kasse-recovery-'));
async function call(method, p, body, token) {
  const u = new URL(p, 'http://x');
  const r = await dispatch({ method, path: u.pathname, query: Object.fromEntries(u.searchParams), body: body || {}, token });
  return { s: r.status, j: r.body };
}
const login = (nr, pin) => call('POST', '/api/login', { personal_nr: nr, pin, device: 'Test', kind: 'admin' });

test('Notfall-Code: neue Admin-PIN nur mit passendem, unverbrauchtem Code; protokolliert', async () => {
  init(nodeDriver(path.join(dir, 'r.db')), { demo: true });
  const dev = await activateDevice(call);
  const info = (await call('GET', '/api/pin-reset')).j;
  assert.equal(info.device_id, dev);
  assert.match(info.request_no, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal((await call('GET', '/api/pin-reset')).j.request_no, info.request_no, 'Anfragenummer bleibt bis zur Benutzung gleich');

  // Falsche Codes
  assert.match((await call('POST', '/api/pin-reset/check', { code: await makeCode(dev) })).j.error, /kein Notfall-Code/);
  assert.match((await call('POST', '/api/pin-reset/check', { code: await makeResetCode('AAAA-BBBB-CCCC-DDDD', info.request_no) })).j.error, /anderen Gerät/);
  assert.match((await call('POST', '/api/pin-reset/check', { code: await makeResetCode(dev, 'ZZZZ-ZZZZ') })).j.error, /Anfragenummer/);
  assert.match((await call('POST', '/api/pin-reset/check', { code: 'kaputt' })).j.error, /unvollständig/);
  // Ein Notfall-Code ist kein Freischaltcode
  const code = await makeResetCode(dev, info.request_no);
  assert.match((await call('POST', '/api/license', { code })).j.error, /kein Freischaltcode/);

  // Prüfen → Liste der Administratoren
  const chk = await call('POST', '/api/pin-reset/check', { code });
  assert.equal(chk.s, 200, JSON.stringify(chk.j));
  assert.deepEqual(chk.j.admins.map((a) => a.personal_nr), [1]);
  // Fehleingaben
  assert.match((await call('POST', '/api/pin-reset', { code, personal_nr: 1, pin: '777777', pin2: '777778' })).j.error, /stimmen nicht/);
  assert.equal((await call('POST', '/api/pin-reset', { code, personal_nr: 10, pin: '777777', pin2: '777777' })).s, 404, 'Mitarbeiter ist kein Admin');
  // Gesperrtes Konto (zu viele Fehlversuche) wird mit entsperrt
  for (let i = 0; i < 6; i++) await login(1, '000000');
  // Zurücksetzen
  const ok = await call('POST', '/api/pin-reset', { code, personal_nr: 1, pin: '777777', pin2: '777777' });
  assert.equal(ok.s, 200, JSON.stringify(ok.j));
  assert.equal((await login(1, '123456')).s >= 400, true, 'alte PIN gilt nicht mehr');
  const r = await login(1, '777777');
  assert.equal(r.s, 200, JSON.stringify(r.j));
  // Code ist verbraucht, neue Anfragenummer
  const again = await call('POST', '/api/pin-reset', { code, personal_nr: 1, pin: '888888', pin2: '888888' });
  assert.match(again.j.error, /Anfragenummer/);
  assert.notEqual((await call('GET', '/api/pin-reset')).j.request_no, info.request_no);
  // Protokoll + Prüfkette
  const ev = (await call('GET', '/api/admin/audit?type=ADMIN_PIN_RESET', null, r.j.token)).j.rows;
  assert.equal(ev.length, 1);
  assert.match(ev[0].reason, /Notfall-Code/);
  assert.equal((await call('GET', '/api/admin/integrity', null, r.j.token)).j.ok, true);
});

test('Lizenz-Ablaufwarnung: ab 14 Tagen vorher, dringend ab 3 Tagen, unbefristet nie', () => {
  const st = (e) => ({ licensed: true, expires: e });
  assert.equal(licenseWarning(st(null), '2026-12-02'), null);
  assert.equal(licenseWarning(st('2026-12-20'), '2026-12-02'), null);
  const w14 = licenseWarning(st('2026-12-16'), '2026-12-02');
  assert.equal(w14.days, 14);
  assert.equal(w14.urgent, false);
  assert.match(w14.text, /in 14 Tagen.*16\.12\.2026/);
  assert.match(licenseWarning(st('2026-12-03'), '2026-12-02').text, /morgen/);
  const w0 = licenseWarning(st('2026-12-02'), '2026-12-02');
  assert.equal(w0.urgent, true);
  assert.match(w0.text, /heute/);
  assert.equal(licenseWarning({ licensed: false, expires: '2026-12-03' }, '2026-12-02'), null);
});
