'use strict';

/**
 * Regression coverage for #430: agents can publish JSON manually and leave
 * literal line-break bytes inside a string value. The router should narrowly
 * repair that malformed class, while irreparable JSON remains quarantined and
 * becomes observable in the hive log.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');

async function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-malformed-outbox-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  await hive.ensureAgent({ id: 'worker-1', name: 'Creed', provider: 'claude', cwd: home });

  const outbox = path.join(home, 'hive', 'agents', 'worker-1', 'outbox');
  return { hive, outbox };
}

function writeOutbox(outbox, filename, raw) {
  const file = path.join(outbox, filename);
  fs.writeFileSync(file, raw, 'utf8');
  return file;
}

function eventsFor(hive, filename) {
  return hive.logTail(500).filter((entry) => entry.file === filename);
}

test('valid JSON with an escaped newline keeps the fast path', async (t) => {
  const { hive, outbox } = await floor(t);
  const filename = 'valid.json';
  const body = 'first line\nsecond line';
  writeOutbox(outbox, filename, JSON.stringify({
    to: 'god', act: 'done', subject: 'done', body, requires_reply: false
  }));

  assert.equal(hive.routeOnce(), 1);
  assert.equal(hive.inbox('god-1')[0].body, body);
  assert.equal(fs.existsSync(path.join(outbox, '.sent', filename)), true);
  assert.deepEqual(eventsFor(hive, filename), []);
});

test('literal LF inside a JSON string is repaired and routed', async (t) => {
  const { hive, outbox } = await floor(t);
  const filename = 'literal-lf.json';
  const LF = String.fromCharCode(0x0A);
  const raw = '{"to":"god","act":"done","subject":"done","body":"first line'
    + LF
    + 'second line","requires_reply":false}';
  const file = writeOutbox(outbox, filename, raw);

  assert.equal(fs.readFileSync(file).includes(Buffer.from([0x0A])), true);
  assert.throws(() => JSON.parse(raw));
  assert.equal(hive.routeOnce(), 1);
  assert.equal(hive.inbox('god-1')[0].body, `first line${LF}second line`);
  assert.equal(fs.existsSync(path.join(outbox, '.sent', filename)), true);
  assert.equal(fs.existsSync(path.join(outbox, '.sent', `bad-${filename}`)), false);
  const events = eventsFor(hive, filename);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'outbox-repair');
  assert.equal(events[0].from, 'worker-1');
  assert.equal(events[0].repair, 'literal-line-break');
});

test('literal CRLF inside a JSON string is repaired and preserved', async (t) => {
  const { hive, outbox } = await floor(t);
  const filename = 'literal-crlf.json';
  const CRLF = String.fromCharCode(0x0D, 0x0A);
  const raw = '{"to":"god","act":"done","subject":"done","body":"first line'
    + CRLF
    + 'second line","requires_reply":false}';
  const file = writeOutbox(outbox, filename, raw);

  assert.equal(fs.readFileSync(file).includes(Buffer.from([0x0D, 0x0A])), true);
  assert.throws(() => JSON.parse(raw));
  assert.equal(hive.routeOnce(), 1);
  assert.equal(hive.inbox('god-1')[0].body, `first line${CRLF}second line`);
  assert.equal(eventsFor(hive, filename).filter((entry) => entry.kind === 'outbox-repair').length, 1);
  assert.equal(eventsFor(hive, filename).some((entry) => entry.kind === 'drop'), false);
});

test('irreparable structural JSON is logged and quarantined', async (t) => {
  const { hive, outbox } = await floor(t);
  const filename = 'structural.json';
  writeOutbox(outbox, filename, '{"to":"god","body":');

  assert.equal(hive.routeOnce(), 0);
  assert.equal(hive.inbox('god-1').length, 0);
  assert.equal(fs.existsSync(path.join(outbox, filename)), false);
  assert.equal(fs.existsSync(path.join(outbox, '.sent', `bad-${filename}`)), true);

  const events = eventsFor(hive, filename);
  assert.equal(events.filter((entry) => entry.kind === 'outbox-repair').length, 0);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'drop');
  assert.equal(events[0].reason, 'malformed-json');
  assert.equal(events[0].from, 'worker-1');
  assert.equal('error' in events[0], false, 'parser context and raw payload must not enter the durable log');
});

test('a raw Windows path (lone backslashes) is repaired and delivered with its backslashes', async (t) => {
  const { hive, outbox } = await floor(t);
  const filename = 'win-path.json';
  // As an agent writes it by hand: one backslash each, not a valid escape.
  const raw = '{"to":"god","act":"request","subject":"copy","body":"Copy the site to D:\\sayed afandy\\site now."}';
  writeOutbox(outbox, filename, raw);

  assert.throws(() => JSON.parse(raw));
  assert.equal(hive.routeOnce(), 1);
  assert.equal(hive.inbox('god-1')[0].body, 'Copy the site to D:\\sayed afandy\\site now.');
  assert.equal(fs.existsSync(path.join(outbox, '.sent', filename)), true);
  assert.equal(fs.existsSync(path.join(outbox, '.sent', `bad-${filename}`)), false);
  const events = eventsFor(hive, filename);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'repaired-json');
  assert.equal(events[0].from, 'worker-1');
  assert.equal(events[0].repair, 'lone-backslash');
  assert.equal(hive.inbox('worker-1').length, 0, 'a repaired file sends no notice');
});

test('lone backslashes and a literal line break in one file are both repaired', async (t) => {
  const { hive, outbox } = await floor(t);
  const filename = 'win-path-lf.json';
  const LF = String.fromCharCode(0x0A);
  const raw = '{"to":"god","body":"Folder D:\\work\\site' + LF + 'then deploy"}';
  writeOutbox(outbox, filename, raw);

  assert.equal(hive.routeOnce(), 1);
  assert.equal(hive.inbox('god-1')[0].body, `Folder D:\\work\\site${LF}then deploy`);
  assert.equal(eventsFor(hive, filename)[0].kind, 'repaired-json');
});

test('the repair keeps valid escapes, including \\u sequences, as they are', () => {
  const { repairLoneBackslashesInJsonStrings } = loadTs('src/main/hive/helpers.ts');
  const ok = '{"a":"x\\ny\\t\\"q\\" \\\\ \\/ \\u0041"}';
  assert.deepEqual(repairLoneBackslashesInJsonStrings(ok), { text: ok, changed: false });
  const bad = '{"a":"D:\\sayed \\u00zz"}';
  const fixed = repairLoneBackslashesInJsonStrings(bad);
  assert.equal(fixed.changed, true);
  assert.equal(JSON.parse(fixed.text).a, 'D:\\sayed \\u00zz');
});

test('an irreparable file tells its sender at once, as a system inform', async (t) => {
  const { hive, outbox } = await floor(t);
  const filename = 'broken.json';
  writeOutbox(outbox, filename, '{"to":"god","body":');

  assert.equal(hive.routeOnce(), 0, 'the notice is not counted as routed mail');
  assert.equal(hive.inbox('god-1').length, 0);
  const notices = hive.inbox('worker-1');
  assert.equal(notices.length, 1);
  assert.equal(notices[0].from, 'system');
  assert.equal(notices[0].act, 'inform');
  assert.equal(notices[0].requires_reply, false);
  assert.match(notices[0].subject, /^\[not sent: your outbox file broken\.json is not valid JSON: /);
  assert.match(notices[0].body, /forward slashes/);
  assert.match(notices[0].body, /Write tool/);

  // No loop: a second pass finds nothing new and sends nothing more.
  assert.equal(hive.routeOnce(), 0);
  assert.equal(hive.inbox('worker-1').length, 1);
});

test('a Windows path whose backslashes are partly valid escapes is quarantined, never guessed', async (t) => {
  const { hive, outbox } = await floor(t);
  const filename = 'ambiguous.json';
  // `\s` is lone, but `\n` is a valid escape: repairing would deliver D:\site<newline>ew.
  const raw = '{"to":"god","act":"request","subject":"copy","body":"Copy it to D:\\site\\new now."}';
  writeOutbox(outbox, filename, raw);

  assert.throws(() => JSON.parse(raw));
  assert.equal(hive.routeOnce(), 0);
  assert.equal(hive.inbox('god-1').length, 0, 'the wrong path is never delivered');
  assert.equal(fs.existsSync(path.join(outbox, '.sent', `bad-${filename}`)), true);
  const events = eventsFor(hive, filename);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'drop');
  assert.equal(events[0].reason, 'ambiguous-backslash');
  const notices = hive.inbox('worker-1');
  assert.equal(notices.length, 1);
  assert.match(notices[0].body, /forward slashes/);
  assert.match(notices[0].body, /JSON\.stringify/);
});

test('ambiguity: a letter escape beside lone backslashes or after a drive letter; plain repairs stay', () => {
  const { ambiguousBackslashesInJsonStrings: amb } = loadTs('src/main/hive/helpers.ts');
  assert.equal(amb('{"a":"D:\\site\\new"}'), true);
  assert.equal(amb('{"a":"D:\\sayed\\x","b":"C:\\temp"}'), true, 'a drive letter then \\t elsewhere in the file');
  assert.equal(amb('{"a":"D:\\sayed afandy\\site"}'), false);
  assert.equal(amb('{"a":"line\\nbreak","b":"D:\\sayed"}'), false, 'escapes in another string with no path are fine');
  // A literal line break byte is no escape: the mixed repair of the earlier test still goes through.
  assert.equal(amb('{"a":"Folder D:\\work\\site' + String.fromCharCode(0x0A) + 'then"}'), false);
});

test('a draft that cannot be archived is not routed or noticed again each tick (claim first)', async (t) => {
  const { hive, outbox } = await floor(t);
  const sentDir = path.join(outbox, '.sent');
  fs.rmSync(sentDir, { recursive: true, force: true });
  // A FILE where .sent should be: the archive can neither be made nor written.
  fs.writeFileSync(sentDir, 'not a folder');
  writeOutbox(outbox, 'a-broken.json', '{"to":"god","body":');
  writeOutbox(outbox, 'b-path.json', '{"to":"god","act":"inform","body":"Folder D:\\sayed afandy"}');

  for (let i = 0; i < 3; i++) assert.equal(hive.routeOnce(), 0);
  assert.equal(hive.inbox('god-1').length, 0, 'never delivered while it cannot be claimed');
  assert.equal(hive.inbox('worker-1').length, 0, 'no notice every tick');
  const claims = hive.logTail(500).filter((e) => e.kind === 'outbox-claim-failed');
  assert.deepEqual(claims.map((e) => e.file).sort(), ['a-broken.json', 'b-path.json'], 'logged once each');

  // The folder is back: each draft goes out exactly once.
  fs.rmSync(sentDir, { force: true });
  fs.mkdirSync(sentDir);
  assert.equal(hive.routeOnce(), 1);
  assert.equal(hive.routeOnce(), 0);
  assert.equal(hive.inbox('god-1').length, 1);
  assert.equal(hive.inbox('worker-1').length, 1, 'one notice for the broken draft');
});

test('escaped quotes and backslashes keep their JSON semantics', async (t) => {
  const { hive, outbox } = await floor(t);
  const filename = 'escaped.json';
  const body = 'quoted: "hello"; path: C:\\tmp; escaped newline: \\n';
  writeOutbox(outbox, filename, JSON.stringify({ to: 'god', body }));

  assert.equal(hive.routeOnce(), 1);
  assert.equal(hive.inbox('god-1')[0].body, body);
  assert.deepEqual(eventsFor(hive, filename), []);
});

test('an irreparable poison file does not block a valid file in the same pass', async (t) => {
  const { hive, outbox } = await floor(t);
  writeOutbox(outbox, 'a-poison.json', '{"to":"god","body":');
  writeOutbox(outbox, 'b-good.json', JSON.stringify({ to: 'god', act: 'inform', body: 'still routed' }));

  assert.equal(hive.routeOnce(), 1);
  assert.equal(hive.inbox('god-1').length, 1);
  assert.equal(hive.inbox('god-1')[0].body, 'still routed');
  assert.equal(fs.existsSync(path.join(outbox, '.sent', 'bad-a-poison.json')), true);
  assert.equal(fs.existsSync(path.join(outbox, '.sent', 'b-good.json')), true);
  assert.equal(eventsFor(hive, 'a-poison.json')[0].reason, 'malformed-json');
});
