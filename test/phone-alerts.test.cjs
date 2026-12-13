'use strict';
/** Phone alerts (owner, 2026-12-09): shared/phoneAlerts.ts and main/phoneAlerts.ts, with a fake fetch. */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const rules = loadTs('src/shared/phoneAlerts.ts');
const { PhoneAlerts } = loadTs('src/main/phoneAlerts.ts');

const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ';

function harness(cfg, secrets = {}, status = 200) {
  const sent = [];
  const logs = [];
  let now = 1_000_000;
  const alerts = new PhoneAlerts({
    config: () => cfg,
    secret: (ref, url) => (secrets[ref] && secrets[ref].url === url ? secrets[ref].value : undefined),
    fetch: async (url, init) => { sent.push({ url, ...init }); return { ok: status < 300, status }; },
    log: (e) => logs.push(e),
    now: () => now
  });
  return { alerts, sent, logs, advance: (ms) => { now += ms; } };
}

const ntfy = { [rules.NTFY_TOPIC_REF]: { url: 'https://ntfy.sh', value: 'my-secret-topic-9f3a' } };
const tg = { [rules.TELEGRAM_TOKEN_REF]: { url: rules.TELEGRAM_API, value: TOKEN } };

test('off by default: nothing is sent until enabled and a channel is filled in', async () => {
  let h = harness(undefined, ntfy);
  assert.equal((await h.alerts.alert('needsHuman', { agent: 'Jim' })).skipped, 'off');
  h = harness({ enabled: true }, {});
  assert.equal((await h.alerts.alert('needsHuman', { agent: 'Jim' })).skipped, 'no-channel');
  h = harness({ enabled: true, ntfyServer: 'https://ntfy.sh' }, {});
  assert.equal((await h.alerts.alert('needsHuman', { agent: 'Jim' })).skipped, 'no-channel');
  assert.equal(h.sent.length, 0);
});

test('ntfy: a short title only; the topic goes in the body, never in a log', async () => {
  const h = harness({ enabled: true, ntfyServer: 'https://ntfy.sh' }, ntfy);
  const r = await h.alerts.alert('needsHuman', { agent: 'Jim', card: 'SHOP-7' });
  assert.equal(r.ok, true);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].url, 'https://ntfy.sh/');
  const body = JSON.parse(h.sent[0].body);
  assert.equal(body.topic, 'my-secret-topic-9f3a');
  assert.equal(body.message, 'Jim needs you (SHOP-7)');
  assert.doesNotMatch(JSON.stringify(h.logs), /my-secret-topic|Jim needs you/);
});

test('telegram: sent with the sealed token; a failure never logs the URL', async () => {
  const h = harness({ enabled: true, telegramChatId: '-1001234' }, tg, 500);
  const r = await h.alerts.alert('fullBuildDone', { project: 'Shop' });
  assert.equal(r.ok, false);
  assert.deepEqual(r.errors, ['telegram: HTTP 500']);
  assert.equal(JSON.parse(h.sent[0].body).text, 'Full Build finished: Shop, report ready');
  assert.doesNotMatch(JSON.stringify(h.logs), new RegExp(TOKEN.split(':')[1]));
  // A thrown fetch (its message could hold the URL) is reported without its words.
  const k = new PhoneAlerts({
    config: () => ({ enabled: true, telegramChatId: '-1001234' }),
    secret: () => TOKEN,
    fetch: async (url) => { throw new Error(`failed ${url}`); },
    log: () => {}
  });
  const r2 = await k.alert('blocked', { agent: 'Pam' });
  assert.deepEqual(r2.errors, ['telegram: not reached']);
});

test('a secret sealed for another address is not used', async () => {
  const h = harness({ enabled: true, ntfyServer: 'https://push.example.com' }, ntfy);
  assert.equal((await h.alerts.alert('needsHuman', { agent: 'Jim' })).skipped, 'no-channel');
});

test('kinds can be turned off; repeats and floods are dropped', async () => {
  let h = harness({ enabled: true, ntfyServer: 'https://ntfy.sh', kinds: { blocked: false } }, ntfy);
  assert.equal((await h.alerts.alert('blocked', { agent: 'Jim' })).skipped, 'kind-off');
  h = harness({ enabled: true, ntfyServer: 'https://ntfy.sh' }, ntfy);
  assert.equal((await h.alerts.alert('plansOut', { agent: 'Jim' })).ok, true);
  assert.equal((await h.alerts.alert('plansOut', { agent: 'Jim' })).skipped, 'repeat');
  h.advance(rules.ALERT_GAP_MS);
  assert.equal((await h.alerts.alert('plansOut', { agent: 'Jim' })).ok, true);
  for (let i = 0; i < 30; i++) await h.alerts.alert('needsHuman', { agent: `Agent ${i}` });
  assert.equal(h.sent.length, rules.ALERTS_PER_HOUR);
});

test('the test button sends even when alerts are off, to what is filled in', async () => {
  const h = harness({ enabled: false, ntfyServer: 'https://ntfy.sh', telegramChatId: '42' }, { ...ntfy, ...tg });
  const r = await h.alerts.test();
  assert.deepEqual(r.sent, ['ntfy', 'telegram']);
  assert.equal(JSON.parse(h.sent[0].body).message, 'Afandi Coder: test alert');
});

test('titles are names and fixed words only; config is cleaned', () => {
  assert.equal(rules.alertTitle('needsHuman', { agent: 'Jim\n‮evil', card: '../x' }), 'Jim evil needs you');
  assert.equal(rules.alertTitle('blocked', {}), 'An agent is waiting for your decision');
  assert.equal(rules.cleanNtfyServer('http://ntfy.sh'), null);
  assert.equal(rules.cleanNtfyServer('http://192.168.1.50:8080/'), 'http://192.168.1.50:8080');
  assert.equal(rules.cleanNtfyServer('https://user:pw@ntfy.sh'), null);
  assert.equal(rules.ntfyTopicOk('a/b'), false);
  assert.equal(rules.telegramTokenOk(TOKEN), true);
  assert.equal(rules.telegramChatOk('-100123'), true);
  assert.deepEqual(rules.cleanAlertsConfig({ enabled: 'yes', ntfyServer: 'ftp://x', kinds: { blocked: false, junk: false } }), { enabled: false, kinds: { blocked: false } });
});
